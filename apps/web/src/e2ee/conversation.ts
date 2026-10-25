import { decryptText, encryptText, newConversationKey, unwrap, wrapFor, type Key } from '@kenareham/shared/src/e2ee';
import type { DeviceKey } from './keystore';

/** What GET /api/dms/:id/e2ee answers. */
export interface ConversationInfo {
  epoch: number;
  rotationNeeded: boolean;
  keys: Array<{ epoch: number; wrapped: string; wrapperId: string; wrapperPublicKey: string; recipientKeyVersion: number }>;
  members: Array<{ userId: string; publicKey: string | null; keyVersion: number | null }>;
}

export interface Payload {
  epoch: number;
  ciphertext: string;
}

/** The calls a conversation needs (the real ones go to the API; tests pass fakes). */
export interface Transport {
  info: (channelId: string) => Promise<ConversationInfo>;
  rotate: (channelId: string, body: { epoch: number; keys: Array<{ recipientId: string; recipientKeyVersion: number; wrapped: string }> }) => Promise<unknown>;
}

/** A failure the app explains in words (the code is a translation key under `e2ee.`). */
export class E2eeError extends Error {
  constructor(
    public code: 'members_not_ready' | 'no_key' | 'my_key_changed',
    public userIds: string[] = [],
  ) {
    super(code);
  }
}

/** API answers that mean "the conversation's key moved on: load it again and try once more". */
const RETRY_CODES = new Set(['e2ee_rotate_needed', 'e2ee_epoch_moved', 'e2ee_keys_outdated']);
const codeOf = (e: unknown) => (e as { code?: string } | null)?.code ?? '';

/**
 * One end-to-end encrypted conversation as seen from this browser: its keys (unwrapped on demand and kept in memory
 * only), making a new key when the people or their keys changed, and encrypting / decrypting text.
 */
export class ConversationCrypto {
  private info: ConversationInfo | null = null;
  private loading: Promise<ConversationInfo> | null = null;
  private keys = new Map<number, Promise<Key | null>>();
  /** ciphertext -> text (null: cannot be opened here); also primed with what this browser just sent */
  private texts = new Map<string, string | null>();
  private listeners = new Set<() => void>();
  /** key generations I asked the server about without getting a key */
  private asked = new Set<number>();

  constructor(
    readonly channelId: string,
    private me: DeviceKey,
    private transport: Transport,
  ) {}

  /** Re-render hook: called when keys or texts changed. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const fn of this.listeners) fn();
  }

  /** The people and their public keys as the server last said (for safety numbers and key-change warnings). */
  members(): ConversationInfo['members'] {
    return this.info?.members ?? [];
  }

  /** Something changed on the server (a new key, someone's key reset): load again; retry what failed. */
  invalidate(): void {
    this.info = null;
    this.asked.clear();
    for (const [ct, v] of this.texts) if (v === null) this.texts.delete(ct);
    this.emit();
  }

  async load(): Promise<ConversationInfo> {
    if (this.info) return this.info;
    if (!this.loading) {
      this.loading = this.transport
        .info(this.channelId)
        .then((info) => {
          for (const k of info.keys) {
            if (this.keys.has(k.epoch)) continue;
            const ctx = { channelId: this.channelId, epoch: k.epoch, recipientId: this.me.userId, wrapperId: k.wrapperId };
            this.keys.set(
              k.epoch,
              unwrap(this.me.privateKey, k.wrapperPublicKey, k.wrapped, ctx).catch(() => null), // wrapped for an older key of mine
            );
          }
          this.info = info;
          this.emit();
          return info;
        })
        .finally(() => {
          this.loading = null;
        });
    }
    return this.loading;
  }

  /** The current key generation, making a new one first when needed. */
  async current(): Promise<{ epoch: number; key: Key }> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const info = await this.load();
      const key = info.epoch > 0 && !info.rotationNeeded ? await this.keys.get(info.epoch) : null;
      if (key) return { epoch: info.epoch, key };
      if (!info.rotationNeeded && info.epoch > 0) throw new E2eeError('no_key');
      try {
        return await this.rotate(info);
      } catch (e) {
        if (!RETRY_CODES.has(codeOf(e))) throw e;
        this.invalidate(); // someone else was faster, or a key changed meanwhile
      }
    }
    throw new E2eeError('no_key');
  }

  private async rotate(info: ConversationInfo): Promise<{ epoch: number; key: Key }> {
    const missing = info.members.filter((m) => !m.publicKey || !m.keyVersion).map((m) => m.userId);
    if (missing.length) throw new E2eeError('members_not_ready', missing);
    const mine = info.members.find((m) => m.userId === this.me.userId);
    if (!mine || mine.publicKey !== this.me.publicKey) throw new E2eeError('my_key_changed');
    const epoch = info.epoch + 1;
    const { raw, key } = await newConversationKey();
    const keys = [];
    for (const m of info.members) {
      const ctx = { channelId: this.channelId, epoch, recipientId: m.userId, wrapperId: this.me.userId };
      keys.push({ recipientId: m.userId, recipientKeyVersion: m.keyVersion!, wrapped: await wrapFor(this.me.privateKey, m.publicKey!, raw, ctx) });
    }
    await this.transport.rotate(this.channelId, { epoch, keys });
    this.keys.set(epoch, Promise.resolve(key));
    this.info = { ...info, epoch, rotationNeeded: false };
    this.emit();
    return { epoch, key };
  }

  async encrypt(text: string): Promise<Payload> {
    const { epoch, key } = await this.current();
    const ciphertext = await encryptText(key, text, { channelId: this.channelId, epoch, senderId: this.me.userId });
    this.texts.set(ciphertext, text);
    return { epoch, ciphertext };
  }

  /**
   * Encrypt and hand the result to `send` (a POST or PATCH). When the server says the key moved on in the meantime,
   * load the conversation again and try once more.
   */
  async send<T>(text: string, send: (p: Payload) => Promise<T>): Promise<T> {
    try {
      return await send(await this.encrypt(text));
    } catch (e) {
      if (!RETRY_CODES.has(codeOf(e))) throw e;
      this.invalidate();
      return send(await this.encrypt(text));
    }
  }

  /** The text of a message, if it has been opened already: string, null (cannot be opened here) or undefined (not yet). */
  peek(ciphertext: string): string | null | undefined {
    return this.texts.get(ciphertext);
  }

  async decrypt(p: Payload, senderId: string): Promise<string | null> {
    const known = this.texts.get(p.ciphertext);
    if (known !== undefined) return known;
    let text: string | null = null;
    try {
      await this.load(); // also waits for a load another message started (many messages open at once)
      if (!this.keys.has(p.epoch) && !this.asked.has(p.epoch)) {
        this.asked.add(p.epoch); // once: older keys were never meant for me (I joined later)
        this.info = null; // possibly a key made after we loaded: ask again
        await this.load();
      }
      const key = await this.keys.get(p.epoch);
      if (key) text = await decryptText(key, p.ciphertext, { channelId: this.channelId, epoch: p.epoch, senderId });
    } catch {
      text = null;
    }
    this.texts.set(p.ciphertext, text);
    this.emit();
    return text;
  }
}
