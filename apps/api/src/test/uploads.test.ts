import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Permission, permsToString } from '@kenareham/shared';
import { ClamdScanner } from '../scanner';
import { multipartFile, startFakeClamd, type FakeClamd } from './fakes';
import { Client, json, makeTestApp, makeWorld, registerUser, type TestApp, type World } from './helpers';

let t: TestApp;
let w: World;
let clamd: FakeClamd;
beforeAll(async () => {
  t = await makeTestApp();
  clamd = await startFakeClamd();
}, 60_000);
afterAll(async () => {
  await clamd.close();
  await t.close();
});
beforeEach(async () => {
  await t.reset();
  clamd.setBroken(false);
  w = await makeWorld(t);
});

const P = (...f: bigint[]) => permsToString(f.reduce((a, b) => a | b, 0n));
const upload = (c: Client, name: string, data: Buffer, type = 'application/octet-stream', ch = w.generalId) => {
  const m = multipartFile(name, data, type);
  return c.req('POST', `/api/channels/${ch}/attachments`, m.payload, m.headers);
};
const send = (c: Client, body: object, ch = w.generalId) => c.post(`/api/channels/${ch}/messages`, body);
const useScanner = () => (t.rt.ctx.scanner = new ClamdScanner('127.0.0.1', clamd.port));
const blobFiles = (): string[] =>
  existsSync(t.uploadDir) ? readdirSync(t.uploadDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)) : [];
const jpeg = (width: number, height: number, meta: Record<string, unknown> = {}) =>
  sharp({ create: { width, height, channels: 3, background: '#d4af37' } }).withMetadata(meta).jpeg().toBuffer();
// 1x1 animated-capable GIF header
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

describe('upload, attach, download', () => {
  it('round-trips a file: encrypted on disk, name sealed in the database, served only to channel members', async () => {
    const secret = Buffer.from('Quarterly gold report: confidential figures 1234567890');
    const up = await upload(w.bob, 'report نهایی.txt', secret);
    expect(up.statusCode).toBe(201);
    const att = json(up);
    expect(att).toMatchObject({ name: 'report نهایی.txt', size: secret.length, hasThumb: false, mime: 'application/octet-stream' });

    // what is really stored
    const files = blobFiles();
    expect(files).toHaveLength(1);
    const onDisk = readFileSync(files[0]);
    expect(onDisk.includes('confidential')).toBe(false); // ciphertext only
    expect(onDisk.length).toBe(secret.length + 28); // nonce + tag + data
    const row: any = await t.rt.ctx.db.execute(sql`select name_enc, key_wrapped from attachments where id = ${att.id}`);
    const stored = (row.rows ?? row)[0];
    expect(stored.name_enc).not.toContain('report');
    expect(stored.key_wrapped).not.toMatch(/^[A-Za-z0-9+/=]{43,44}$/); // the file key itself is wrapped, not stored raw

    // only the uploader can fetch it before it is sent
    expect((await w.bob.get(`/api/attachments/${att.id}`)).statusCode).toBe(200);
    expect((await w.carol.get(`/api/attachments/${att.id}`)).statusCode).toBe(404);

    const msg = json(await send(w.bob, { content: 'here you go', attachmentIds: [att.id] }));
    expect(msg.attachments).toEqual([att]);
    const dl = await w.carol.get(`/api/attachments/${att.id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.equals(secret)).toBe(true);
    expect(String(dl.headers['content-disposition'])).toMatch(/^attachment; filename="report .*"; filename\*=UTF-8''report%20/);

    const dave = await registerUser(t, w.admin, 'dave', '10.60.0.1');
    expect((await dave.get(`/api/attachments/${att.id}`)).statusCode).toBe(404);
    expect((await new Client(t, undefined, '10.60.0.2').get(`/api/attachments/${att.id}`)).statusCode).toBe(401);
  });

  it('every file has its own key', async () => {
    const same = Buffer.from('identical content');
    await upload(w.bob, 'a.bin', same);
    await upload(w.bob, 'b.bin', same);
    const [a, b] = blobFiles().map((f) => readFileSync(f));
    expect(a.subarray(28).equals(b.subarray(28))).toBe(false);
  });

  it('allows a message that is only files, and attaches each upload exactly once', async () => {
    const att = json(await upload(w.bob, 'note.txt', Buffer.from('hi')));
    const first = await send(w.bob, { attachmentIds: [att.id] });
    expect(first.statusCode).toBe(201);
    expect(json(first).content).toBe('');
    const again = await send(w.bob, { attachmentIds: [att.id] });
    expect(again.statusCode).toBe(400);
    expect(json(again).error.code).toBe('invalid_attachment');
    // somebody else's upload cannot be attached either
    const other = json(await upload(w.carol, 'c.txt', Buffer.from('x')));
    expect((await send(w.bob, { content: 'steal', attachmentIds: [other.id] })).statusCode).toBe(400);
    expect((await w.carol.get('/api/channels/' + w.generalId + '/messages').then(json)).items).toHaveLength(1);
  });

  it('checks permissions before reading the body', async () => {
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.bob, allow: '0', deny: P(Permission.AttachFiles) });
    expect((await upload(w.bob, 'x.txt', Buffer.from('x'))).statusCode).toBe(403);
    expect((await upload(w.carol, 'x.txt', Buffer.from('x'))).statusCode).toBe(201);
    const dave = await registerUser(t, w.admin, 'dave', '10.60.1.1');
    expect((await upload(dave, 'x.txt', Buffer.from('x'))).statusCode).toBe(404);
  });

  it('refuses empty files, bad requests and too many waiting uploads', async () => {
    expect((await upload(w.bob, 'empty.txt', Buffer.alloc(0))).statusCode).toBe(400);
    const none = await w.bob.req('POST', `/api/channels/${w.generalId}/attachments`, Buffer.from('{}'), { 'content-type': 'application/json' });
    expect([400, 406, 415]).toContain(none.statusCode); // not a multipart upload
    for (let i = 0; i < 10; i++) expect((await upload(w.bob, `f${i}.txt`, Buffer.from('x' + i))).statusCode).toBe(201);
    const res = await upload(w.bob, 'eleventh.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(400);
    expect(json(res).error.code).toBe('too_many_pending');
  });

  it('enforces the platform size limit (admin setting)', async () => {
    expect((await w.admin.put('/api/admin/settings', { uploadMaxMb: 1 })).statusCode).toBe(200);
    expect((await upload(w.bob, 'ok.bin', Buffer.alloc(900 * 1024, 1))).statusCode).toBe(201);
    const big = await upload(w.bob, 'big.bin', Buffer.alloc(1100 * 1024, 2));
    expect(big.statusCode).toBe(413);
    expect(json(big).error.code).toBe('file_too_large');
    expect((await w.admin.put('/api/admin/settings', { uploadMaxMb: 0 })).statusCode).toBe(400);
    expect((await w.admin.put('/api/admin/settings', { uploadMaxMb: 500 })).statusCode).toBe(400);
    expect((await w.bob.put('/api/admin/settings', { uploadMaxMb: 5 })).statusCode).toBe(403);
  });

  it('the uploader can discard a waiting file (and it leaves the disk)', async () => {
    const att = json(await upload(w.bob, 'oops.txt', Buffer.from('oops')));
    expect(blobFiles()).toHaveLength(1);
    expect((await w.carol.del(`/api/attachments/${att.id}`)).statusCode).toBe(404);
    expect((await w.bob.del(`/api/attachments/${att.id}`)).statusCode).toBe(204);
    expect(blobFiles()).toHaveLength(0);
    expect((await w.bob.get(`/api/attachments/${att.id}`)).statusCode).toBe(404);
  });
});

describe('what is served inline and what is not', () => {
  it('re-encodes photos: metadata stripped, orientation applied, thumbnail made', async () => {
    const photo = await jpeg(40, 20, { orientation: 6, exif: { IFD0: { Copyright: 'TOP-SECRET-LOCATION' } } });
    expect((await sharp(photo).metadata()).exif).toBeDefined(); // the fixture really carries EXIF
    expect(photo.includes('TOP-SECRET-LOCATION')).toBe(true);

    const att = json(await upload(w.bob, 'holiday.jpg', photo, 'image/jpeg'));
    expect(att).toMatchObject({ mime: 'image/jpeg', width: 20, height: 40, hasThumb: true }); // rotated: 40x20 -> 20x40
    await send(w.bob, { attachmentIds: [att.id] });

    const file = await w.carol.get(`/api/attachments/${att.id}`);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(String(file.headers['content-disposition'])).toMatch(/^inline/);
    expect(file.rawPayload.includes('TOP-SECRET-LOCATION')).toBe(false);
    const meta = await sharp(file.rawPayload).metadata();
    expect(meta.exif).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([20, 40]);

    const thumb = await w.carol.get(`/api/attachments/${att.id}/thumb`);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/webp');
    expect(blobFiles().filter((f) => f.endsWith('.thumb'))).toHaveLength(1);
  });

  it('keeps GIFs untouched so animation survives', async () => {
    const att = json(await upload(w.bob, 'blink.gif', GIF, 'image/gif'));
    expect(att.mime).toBe('image/gif');
    await send(w.bob, { attachmentIds: [att.id] });
    expect((await w.carol.get(`/api/attachments/${att.id}`)).rawPayload.equals(GIF)).toBe(true);
  });

  it('never serves anything but real images inline, and never trusts the claimed type', async () => {
    const html = Buffer.from('<html><script>alert(document.cookie)</script></html>');
    const fakePng = json(await upload(w.bob, 'cute.png', html, 'image/png')); // claims to be an image
    const exe = json(await upload(w.bob, 'setup.exe', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]), 'application/x-msdownload'));
    const svg = json(await upload(w.bob, 'logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml'));
    await send(w.bob, { attachmentIds: [fakePng.id, exe.id, svg.id] });
    for (const a of [fakePng, exe, svg]) {
      const r = await w.carol.get(`/api/attachments/${a.id}`);
      expect(r.headers['content-type'], a.name).toBe('application/octet-stream');
      expect(String(r.headers['content-disposition']), a.name).toMatch(/^attachment/);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(String(r.headers['content-security-policy'])).toContain('sandbox');
      expect((await w.carol.get(`/api/attachments/${a.id}/thumb`)).statusCode).toBe(404);
    }
  });

  it('rejects corrupt images', async () => {
    const bad = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]); // JPEG header, garbage body
    const res = await upload(w.bob, 'broken.jpg', bad, 'image/jpeg');
    expect(res.statusCode).toBe(400);
    expect(json(res).error.code).toBe('invalid_image');
    expect(blobFiles()).toHaveLength(0);
  });

  it('safe file names: path parts and control characters are dropped', async () => {
    const att = json(await upload(w.bob, '../../etc/pass\u0000wd<>.txt', Buffer.from('x')));
    expect(att.name).toBe('passwd.txt');
  });
});

describe('losing access, deleting', () => {
  it('stops serving a file when the reader loses access to the channel', async () => {
    const att = json(await upload(w.bob, 'secret.txt', Buffer.from('s3cret')));
    await send(w.bob, { attachmentIds: [att.id] });
    expect((await w.carol.get(`/api/attachments/${att.id}`)).statusCode).toBe(200);
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.carol, allow: '0', deny: P(Permission.ViewChannel) });
    expect((await w.carol.get(`/api/attachments/${att.id}`)).statusCode).toBe(404);
    await w.alice.req('PUT', `/api/channels/${w.generalId}/overwrites`, { targetType: 'member', targetId: w.ids.carol, allow: '0', deny: P(Permission.ReadHistory) });
    expect((await w.carol.get(`/api/attachments/${att.id}`)).statusCode).toBe(403);
    kick: {
      await w.alice.post(`/api/servers/${w.serverId}/members/${w.ids.bob}/kick`);
      expect((await w.bob.get(`/api/attachments/${att.id}`)).statusCode).toBe(404);
    }
  });

  it('removes the encrypted file when its message, channel or server is deleted', async () => {
    const a1 = json(await upload(w.bob, 'one.txt', Buffer.from('one')));
    const m1 = json(await send(w.bob, { attachmentIds: [a1.id] }));
    expect(blobFiles()).toHaveLength(1);
    await w.bob.del(`/api/messages/${m1.id}`);
    expect(blobFiles()).toHaveLength(0);

    const other = json(await w.alice.post(`/api/servers/${w.serverId}/channels`, { name: 'files', type: 'text' })).id;
    const a2 = json(await upload(w.bob, 'two.txt', Buffer.from('two'), 'text/plain', other));
    await send(w.bob, { attachmentIds: [a2.id] }, other);
    expect(blobFiles()).toHaveLength(1);
    await w.alice.del(`/api/channels/${other}`);
    expect(blobFiles()).toHaveLength(0);

    const a3 = json(await upload(w.bob, 'three.txt', Buffer.from('three')));
    await send(w.bob, { attachmentIds: [a3.id] });
    expect(blobFiles()).toHaveLength(1);
    await w.alice.req('DELETE', `/api/servers/${w.serverId}`, { confirmName: 'Gold Hall' });
    expect(blobFiles()).toHaveLength(0);
    const left: any = await t.rt.ctx.db.execute(sql`select count(*)::int as n from attachments`);
    expect((left.rows ?? left)[0].n).toBe(0);
    expect(existsSync(t.uploadDir) ? statSync(t.uploadDir).isDirectory() : true).toBe(true);
  });

  it('deleting a message with a thread removes the files of the thread replies too', async () => {
    const parent = json(await send(w.alice, { content: 'topic' }));
    const th = json(await w.alice.post(`/api/messages/${parent.id}/thread`, {}));
    const att = json(await upload(w.bob, 'inthread.txt', Buffer.from('t')));
    await send(w.bob, { content: 'file in thread', threadId: th.id, attachmentIds: [att.id] });
    expect(blobFiles()).toHaveLength(1);
    await w.alice.del(`/api/messages/${parent.id}`);
    expect(blobFiles()).toHaveLength(0);
  });
});

describe('antivirus policy (ClamAV)', () => {
  const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

  it('does not scan unless the platform, the server or the user requires it', async () => {
    useScanner();
    expect((await upload(w.bob, 'plain.txt', EICAR)).statusCode).toBe(201); // nobody asked for scanning
    expect(clamd.scans()).toBe(0);
  });

  it('platform-wide scanning blocks infected files and passes clean ones', async () => {
    useScanner();
    expect((await w.admin.put('/api/admin/settings', { scanUploads: true })).statusCode).toBe(200);
    const bad = await upload(w.bob, 'virus.txt', EICAR);
    expect(bad.statusCode).toBe(422);
    expect(json(bad).error.code).toBe('malware_detected');
    expect(blobFiles()).toHaveLength(0);

    const ok = json(await upload(w.bob, 'fine.txt', Buffer.from('just text')));
    expect(ok.name).toBe('fine.txt');
    expect(clamd.scans()).toBe(2);
    const scanned: any = await t.rt.ctx.db.execute(sql`select scanned from attachments where id = ${ok.id}`);
    expect((scanned.rows ?? scanned)[0].scanned).toBe(true);
    const audit = json(await w.admin.get('/api/admin/audit?action=upload.blocked')).items;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).toContain('Eicar-Test-Signature');
  });

  it('refuses the upload when scanning is required but the scanner is unreachable', async () => {
    useScanner();
    await w.admin.put('/api/admin/settings', { scanUploads: true });
    clamd.setBroken(true);
    const res = await upload(w.bob, 'any.txt', Buffer.from('x'));
    expect(res.statusCode).toBe(503);
    expect(json(res).error.code).toBe('scanner_unavailable');
    expect(blobFiles()).toHaveLength(0);
    clamd.setBroken(false);
    expect((await upload(w.bob, 'any.txt', Buffer.from('x'))).statusCode).toBe(201);
  });

  it('a server can require scanning for its own channels only', async () => {
    useScanner();
    const other = json(await w.alice.post('/api/servers', { name: 'Second' }));
    const otherChannel = other.channels.find((c: any) => c.type === 'text').id;
    expect((await w.admin.post(`/api/admin/servers/${w.serverId}/scan`, { value: true })).statusCode).toBe(204);
    expect((await upload(w.bob, 'virus.txt', EICAR)).statusCode).toBe(422);
    expect((await upload(w.alice, 'virus.txt', EICAR, 'text/plain', otherChannel)).statusCode).toBe(201); // other server is not flagged
    expect((await w.bob.post(`/api/admin/servers/${w.serverId}/scan`, { value: false })).statusCode).toBe(403);
  });

  it('a user can be forced through the scanner everywhere', async () => {
    useScanner();
    expect((await w.admin.post(`/api/admin/users/${w.ids.bob}/force-scan`, { value: true })).statusCode).toBe(204);
    expect((await upload(w.bob, 'virus.txt', EICAR)).statusCode).toBe(422);
    expect((await upload(w.carol, 'virus.txt', EICAR)).statusCode).toBe(201);
    const users = json(await w.admin.get('/api/admin/users?q=bob')).items;
    expect(users[0].forceScan).toBe(true);
    await w.admin.post(`/api/admin/users/${w.ids.bob}/force-scan`, { value: false });
    expect((await upload(w.bob, 'virus2.txt', EICAR)).statusCode).toBe(201);
  });

  it('cannot require scanning when no scanner exists on this server', async () => {
    t.rt.ctx.scanner = null;
    const res = await w.admin.put('/api/admin/settings', { scanUploads: true });
    expect(res.statusCode).toBe(400);
    expect(json(res).error.code).toBe('scanner_unavailable');
    expect((await w.admin.post(`/api/admin/servers/${w.serverId}/scan`, { value: true })).statusCode).toBe(400);
    expect((await w.admin.post(`/api/admin/users/${w.ids.bob}/force-scan`, { value: true })).statusCode).toBe(400);
    expect(json(await w.admin.get('/api/admin/settings')).scannerAvailable).toBe(false);
  });

  it('reports scanner availability to admins', async () => {
    useScanner();
    expect(json(await w.admin.get('/api/admin/settings')).scannerAvailable).toBe(true);
    clamd.setBroken(true);
    expect(json(await w.admin.get('/api/admin/settings')).scannerAvailable).toBe(false);
  });
});
