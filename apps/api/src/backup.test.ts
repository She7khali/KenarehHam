import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, expect, it } from 'vitest';
import { CHUNK, openStream, sealStream, BackupFormatError } from './backup';
import { Keyring } from './crypto';

const ring = new Keyring({ 0: randomBytes(32) });

async function run(t: ReturnType<typeof sealStream>, input: Buffer, piece = 0): Promise<Buffer> {
  const out: Buffer[] = [];
  const pieces: Buffer[] = [];
  const size = piece || Math.max(1, input.length);
  for (let i = 0; i < input.length; i += size) pieces.push(input.subarray(i, i + size));
  await pipeline(Readable.from(pieces), t, async function (src) {
    for await (const c of src) out.push(c as Buffer);
  });
  return Buffer.concat(out);
}
const seal = (data: Buffer, piece = 0) => run(sealStream(ring), data, piece);
const open = (data: Buffer, r = ring, piece = 0) => run(openStream(r), data, piece);

describe('encrypted backup files', () => {
  it('round-trips data of every size around the chunk boundary', async () => {
    for (const n of [0, 1, 100, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK, 2 * CHUNK + 7]) {
      const data = randomBytes(n);
      const sealed = await seal(data);
      expect((await open(sealed)).equals(data), `size ${n}`).toBe(true);
    }
  });

  it('works when the data arrives (and is read back) in tiny pieces', async () => {
    const data = randomBytes(CHUNK + 5000);
    const sealed = await seal(data, 777);
    expect((await open(sealed, ring, 333)).equals(data)).toBe(true);
  });

  it('hides the content and never produces the same file twice', async () => {
    const data = Buffer.from('usernames and hashes '.repeat(1000));
    const a = await seal(data);
    const b = await seal(data);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(Buffer.from('usernames'))).toBe(false);
  });

  it('rejects a flipped bit anywhere: header, length field, ciphertext or tag', async () => {
    const sealed = await seal(randomBytes(3 * CHUNK + 10));
    for (const pos of [0, 4, 6, 21, 22, 40, 5000, CHUNK + 30, sealed.length - 1]) {
      const bad = Buffer.from(sealed);
      bad[pos] ^= 0x01;
      await expect(open(bad), `byte ${pos}`).rejects.toBeInstanceOf(BackupFormatError);
    }
  });

  it('rejects a file that was cut short, at the end or on a chunk boundary', async () => {
    const sealed = await seal(randomBytes(2 * CHUNK + 10));
    const firstChunkEnd = 21 + 4 + CHUNK + 16;
    for (const cut of [0, 10, 21, 25, 1000, firstChunkEnd, firstChunkEnd + 4 + CHUNK + 16, sealed.length - 1]) {
      await expect(open(sealed.subarray(0, cut)), `cut at ${cut}`).rejects.toBeInstanceOf(BackupFormatError);
    }
  });

  it('rejects a cut that also marks the last remaining chunk as the last one', async () => {
    const sealed = await seal(randomBytes(2 * CHUNK + 10));
    const cut = Buffer.from(sealed.subarray(0, 21 + 4 + CHUNK + 16));
    cut[21] |= 0x80; // the attacker sets the 'last chunk' flag on the first chunk
    await expect(open(cut)).rejects.toBeInstanceOf(BackupFormatError);
  });

  it('rejects dropped, repeated or reordered chunks and trailing bytes', async () => {
    const sealed = await seal(randomBytes(3 * CHUNK));
    const head = sealed.subarray(0, 21);
    const size = 4 + CHUNK + 16;
    const c = [0, 1, 2].map((i) => sealed.subarray(21 + i * size, 21 + (i + 1) * size));
    const rest = sealed.subarray(21 + 3 * size); // the final (empty) chunk
    for (const [name, parts] of [
      ['dropped middle', [head, c[0], c[2], rest]],
      ['reordered', [head, c[1], c[0], c[2], rest]],
      ['repeated', [head, c[0], c[0], c[1], c[2], rest]],
    ] as const) {
      await expect(open(Buffer.concat(parts)), name).rejects.toBeInstanceOf(BackupFormatError);
    }
    await expect(open(Buffer.concat([sealed, Buffer.from([0])]))).rejects.toBeInstanceOf(BackupFormatError);
  });

  it('rejects the wrong master key and things that are not backups', async () => {
    const sealed = await seal(Buffer.from('hello'));
    await expect(open(sealed, new Keyring({ 0: randomBytes(32) }))).rejects.toBeInstanceOf(BackupFormatError);
    await expect(open(Buffer.from('this is just some text file, not a backup at all'))).rejects.toBeInstanceOf(BackupFormatError);
    await expect(open(Buffer.alloc(0))).rejects.toBeInstanceOf(BackupFormatError);
  });

  it('keeps working after a master key rotation (the key id is in the header)', async () => {
    const old = randomBytes(32);
    const before = new Keyring({ 0: old });
    const sealed = await run(sealStream(before), Buffer.from('old backup'));
    const after = new Keyring({ 0: old, 1: randomBytes(32) });
    expect((await open(sealed, after)).toString()).toBe('old backup');
  });
});
