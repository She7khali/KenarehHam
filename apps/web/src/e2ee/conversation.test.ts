import { describe, expect, it } from 'vitest';
import { generateIdentity } from '@kenareham/shared/src/e2ee';
import { ConversationCrypto, E2eeError, type ConversationInfo, type Transport } from './conversation';
import type { DeviceKey } from './keystore';

/** A tiny stand-in for the server: one conversation, its key generations and the people in it. */
function fakeServer(people: DeviceKey[]) {
  const state = { epoch: 0, rotationNeeded: true, keys: [] as Array<ConversationInfo['keys'][number] & { recipientId: string }>, members: people.map((p) => ({ userId: p.userId, publicKey: p.publicKey as string | null, keyVersion: p.keyVersion as number | null })) };
  let infoCalls = 0;
  let rotateCalls = 0;
  const transport = (me: DeviceKey): Transport => ({
    info: async () => {
      infoCalls++;
      return { epoch: state.epoch, rotationNeeded: state.rotationNeeded, keys: state.keys.filter((k) => k.recipientId === me.userId), members: state.members.map((m) => ({ ...m })) };
    },
    rotate: async (_id, body) => {
      rotateCalls++;
      if (body.epoch !== state.epoch + 1) throw Object.assign(new Error('moved'), { code: 'e2ee_epoch_moved' });
      state.epoch = body.epoch;
      state.rotationNeeded = false;
      for (const k of body.keys) state.keys.push({ epoch: body.epoch, wrapped: k.wrapped, wrapperId: me.userId, wrapperPublicKey: me.publicKey, recipientKeyVersion: k.recipientKeyVersion, recipientId: k.recipientId });
      return { epoch: body.epoch };
    },
  });
  return { state, transport, calls: () => ({ info: infoCalls, rotate: rotateCalls }) };
}

async function person(userId: string): Promise<DeviceKey> {
  const i = await generateIdentity();
  return { userId, publicKey: i.publicKey, keyVersion: 1, privateKey: i.privateKey };
}

describe('an encrypted conversation in the browser', () => {
  it('makes the first key, and the other person reads what was written', async () => {
    const ann = await person('ann');
    const ben = await person('ben');
    const srv = fakeServer([ann, ben]);
    const a = new ConversationCrypto('c1', ann, srv.transport(ann));
    const sent = await a.encrypt('hello ben');
    expect(sent.epoch).toBe(1);
    expect(a.peek(sent.ciphertext)).toBe('hello ben'); // my own message shows at once
    const b = new ConversationCrypto('c1', ben, srv.transport(ben));
    expect(await b.decrypt(sent, 'ann')).toBe('hello ben');
    // the sender is part of the sealed message: the server cannot put it under another name
    const c = new ConversationCrypto('c1', ben, srv.transport(ben));
    expect(await c.decrypt(sent, 'ben')).toBeNull();
  });

  it('opens many messages at once on a fresh page (they all wait for the same key load)', async () => {
    const ann = await person('ann');
    const ben = await person('ben');
    const srv = fakeServer([ann, ben]);
    const a = new ConversationCrypto('c1', ann, srv.transport(ann));
    const sent = [await a.encrypt('one'), await a.encrypt('two'), await a.encrypt('three')];
    const b = new ConversationCrypto('c1', ben, srv.transport(ben)); // like after a reload: nothing loaded yet
    expect(await Promise.all(sent.map((p) => b.decrypt(p, 'ann')))).toEqual(['one', 'two', 'three']);
  });

  it('when two browsers make a key at once, the slower one takes the winner\'s key', async () => {
    const ann = await person('ann');
    const ben = await person('ben');
    const srv = fakeServer([ann, ben]);
    const a = new ConversationCrypto('c1', ann, srv.transport(ann));
    const b = new ConversationCrypto('c1', ben, srv.transport(ben));
    await b.load(); // ben saw "epoch 0, needs a key" ...
    await a.current(); // ... but ann was faster
    const fromBen = await b.encrypt('hi'); // ben's rotation is refused, he reloads and uses ann's key
    expect(fromBen.epoch).toBe(1);
    expect(srv.state.epoch).toBe(1);
    expect(await a.decrypt(fromBen, 'ben')).toBe('hi');
  });

  it('a newcomer gets the new key only: earlier messages stay closed (and are asked about once)', async () => {
    const ann = await person('ann');
    const ben = await person('ben');
    const cat = await person('cat');
    const srv = fakeServer([ann, ben]);
    const a = new ConversationCrypto('c1', ann, srv.transport(ann));
    const before = await a.encrypt('before cat');
    srv.state.members.push({ userId: 'cat', publicKey: cat.publicKey, keyVersion: 1 });
    srv.state.rotationNeeded = true;
    a.invalidate();
    const after = await a.encrypt('after cat');
    expect(after.epoch).toBe(2);
    const c = new ConversationCrypto('c1', cat, srv.transport(cat));
    expect(await c.decrypt(after, 'ann')).toBe('after cat');
    const asked = srv.calls().info;
    expect(await c.decrypt(before, 'ann')).toBeNull();
    expect(await c.decrypt({ ...before, ciphertext: before.ciphertext + 'x' }, 'ann')).toBeNull();
    expect(srv.calls().info - asked).toBe(1);
  });

  it('cannot make a key while someone has none, or after my own key changed elsewhere', async () => {
    const ann = await person('ann');
    const ben = await person('ben');
    const srv = fakeServer([ann, ben]);
    srv.state.members[1] = { userId: 'ben', publicKey: null, keyVersion: null };
    const a = new ConversationCrypto('c1', ann, srv.transport(ann));
    await expect(a.current()).rejects.toMatchObject({ code: 'members_not_ready', userIds: ['ben'] });
    const other = await person('ann');
    srv.state.members = [{ userId: 'ann', publicKey: other.publicKey, keyVersion: 2 }, { userId: 'ben', publicKey: ben.publicKey, keyVersion: 1 }];
    const stale = new ConversationCrypto('c1', ann, srv.transport(ann));
    await expect(stale.current()).rejects.toBeInstanceOf(E2eeError);
    expect(srv.calls().rotate).toBe(0);
  });

  it('send() tries once more when the key moved on in between', async () => {
    const ann = await person('ann');
    const ben = await person('ben');
    const srv = fakeServer([ann, ben]);
    const a = new ConversationCrypto('c1', ann, srv.transport(ann));
    await a.current();
    let tries = 0;
    const out = await a.send('x', async (p) => {
      tries++;
      if (tries === 1) {
        srv.state.rotationNeeded = true; // someone joined just now
        throw Object.assign(new Error('rotate'), { code: 'e2ee_rotate_needed' });
      }
      return p.epoch;
    });
    expect(tries).toBe(2);
    expect(out).toBe(2);
  });
});
