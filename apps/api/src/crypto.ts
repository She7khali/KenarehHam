import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Envelope encryption for data at rest.
 *
 * master key (32 bytes, from a Docker secret)
 *   -> HKDF -> purpose-specific keys ("messages", "search-index", "key-wrap")
 * Each payload is sealed with AES-256-GCM using a fresh 96-bit nonce.
 *
 * Wire format (base64url of): version(1) | keyId(1) | nonce(12) | tag(16) | ciphertext
 * keyId lets us rotate the master key: old data stays readable while new data uses the new key.
 */

const VERSION = 1;

export type Purpose = 'messages' | 'search-index' | 'key-wrap' | 'backup';

export class Keyring {
  private readonly keys = new Map<number, Buffer>();
  private currentId: number;

  /** @param masterKeys map of keyId (0-255) -> 32-byte master key; the highest id is used for new data */
  constructor(masterKeys: Record<number, Buffer>) {
    const ids = Object.keys(masterKeys).map(Number);
    if (ids.length === 0) throw new Error('Keyring needs at least one master key');
    for (const id of ids) {
      if (!Number.isInteger(id) || id < 0 || id > 255) throw new Error(`Invalid key id ${id}`);
      if (masterKeys[id].length !== 32) throw new Error(`Master key ${id} must be 32 bytes`);
      this.keys.set(id, masterKeys[id]);
    }
    this.currentId = Math.max(...ids);
  }

  private derive(keyId: number, purpose: Purpose): Buffer {
    const master = this.keys.get(keyId);
    if (!master) throw new Error(`Unknown key id ${keyId}`);
    return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `kenareham:${purpose}`, 32));
  }

  /** Id of the master key that new data is sealed with. */
  get currentKeyId(): number {
    return this.currentId;
  }

  /** A one-off key for one file or stream: the purpose key mixed with a random per-file salt (used by backups). */
  fileKey(purpose: Purpose, salt: Buffer, keyId: number): Buffer {
    const master = this.keys.get(keyId);
    if (!master) throw new Error(`Unknown key id ${keyId}`);
    return Buffer.from(hkdfSync('sha256', master, salt, `kenareham:${purpose}:file`, 32));
  }

  /** `aad` binds the ciphertext to its context (e.g. message id) so rows cannot be swapped. */
  seal(plaintext: Buffer | string, purpose: Purpose, aad: string): string {
    const key = this.derive(this.currentId, purpose);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from([VERSION, this.currentId]), nonce, tag, ct]).toString('base64url');
  }

  open(sealed: string, purpose: Purpose, aad: string): Buffer {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 2 + 12 + 16 || raw[0] !== VERSION) throw new Error('Malformed ciphertext');
    const keyId = raw[1];
    const nonce = raw.subarray(2, 14);
    const tag = raw.subarray(14, 30);
    const ct = raw.subarray(30);
    const decipher = createDecipheriv('aes-256-gcm', this.derive(keyId, purpose), nonce);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  }

  openText(sealed: string, purpose: Purpose, aad: string): string {
    return this.open(sealed, purpose, aad).toString('utf8');
  }

  /** True if the ciphertext uses an older master key and should be re-encrypted. */
  needsRotation(sealed: string): boolean {
    return Buffer.from(sealed, 'base64url')[1] !== this.currentId;
  }

  /**
   * Blind index: deterministic keyed hash of a normalized word, scoped to a channel
   * so the same word in two channels does not produce the same token.
   */
  blindIndex(token: string, scope: string): string {
    const key = this.derive(this.currentId, 'search-index');
    return createHmac('sha256', key).update(scope).update('\0').update(token).digest('base64url');
  }
}
