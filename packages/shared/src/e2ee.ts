/**
 * End-to-end encryption for direct messages (ADR-084). Web Crypto only (no library), so it runs the same in the
 * browser and in Node (the tests).
 *
 *  - Every person has one ECDH P-256 key pair, made in their browser. The private half never leaves the browser
 *    unencrypted: the server keeps a backup locked with the person's recovery key (PBKDF2-SHA256 + AES-GCM).
 *  - Every conversation has a random AES-256-GCM key per "epoch" (a new one when people or keys change). It is wrapped
 *    for each person with a key both sides can derive: ECDH(wrapper private, recipient public) -> HKDF-SHA256.
 *  - Messages are AES-GCM encrypted with the conversation key; the additional data binds each message to its
 *    conversation, epoch and sender, so the server cannot move a message elsewhere or put it under another name.
 *  - Safety numbers: a 60-digit code from both people's public keys that they can compare out of band.
 *
 * Not provided (on purpose, documented): forward secrecy inside an epoch, per-device keys, end-to-end files and calls.
 */

export type Key = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

const subtle = () => globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));
/** Web Crypto wants an ArrayBuffer-backed view; a fresh copy satisfies every runtime's types */
const buf = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

export const PBKDF2_ITERATIONS = 600_000;
const P256 = { name: 'ECDH', namedCurve: 'P-256' } as const;

// ---- base64 ----------------------------------------------------------------------------------------------------------

export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const seal = (iv: Uint8Array, ct: ArrayBuffer) => `${toB64(iv)}.${toB64(new Uint8Array(ct))}`;
function unseal(v: string): { iv: Uint8Array; ct: Uint8Array } {
  const [iv, ct] = v.split('.');
  if (!iv || !ct) throw new Error('not an encrypted value');
  return { iv: fromB64(iv), ct: fromB64(ct) };
}

// ---- identity (one key pair per person) ---------------------------------------------------------------------------------

export interface Identity {
  /** usable for ECDH only; cannot be exported again */
  privateKey: Key;
  /** base64 of the raw public key (65 bytes) */
  publicKey: string;
  /** the private key itself (PKCS#8), only to lock it into the backup right after it was made */
  pkcs8: Uint8Array;
}

export async function generateIdentity(): Promise<Identity> {
  const pair = (await subtle().generateKey(P256, true, ['deriveBits'])) as unknown as { privateKey: Key; publicKey: Key };
  const publicKey = toB64(new Uint8Array(await subtle().exportKey('raw', pair.publicKey)));
  const pkcs8 = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey));
  return { privateKey: await importPrivate(pkcs8), publicKey, pkcs8 };
}

/** The private key as a non-extractable key (what the browser keeps). */
export async function importPrivate(pkcs8: Uint8Array): Promise<Key> {
  return subtle().importKey('pkcs8', buf(pkcs8), P256, false, ['deriveBits']);
}

/** The public key that belongs to a private key (to check a restored backup against the published key). */
export async function publicKeyOf(pkcs8: Uint8Array): Promise<string> {
  const k = await subtle().importKey('pkcs8', buf(pkcs8), P256, true, ['deriveBits']);
  const jwk = (await subtle().exportKey('jwk', k)) as { x?: string; y?: string };
  const fromUrl = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const raw = new Uint8Array(65);
  raw[0] = 4;
  raw.set(fromUrl(jwk.x ?? ''), 1);
  raw.set(fromUrl(jwk.y ?? ''), 33);
  return toB64(raw);
}

async function importPublic(publicKey: string): Promise<Key> {
  return subtle().importKey('raw', buf(fromB64(publicKey)), P256, false, []);
}

// ---- conversation keys ---------------------------------------------------------------------------------------------------

export interface WrapContext {
  channelId: string;
  epoch: number;
  recipientId: string;
  wrapperId: string;
}

async function wrappingKey(myPrivate: Key, theirPublic: string, c: WrapContext): Promise<Key> {
  const bits = await subtle().deriveBits({ name: 'ECDH', public: await importPublic(theirPublic) }, myPrivate, 256);
  const hk = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: buf(te.encode(`kenareham-e2ee|${c.channelId}|${c.epoch}`)), info: buf(te.encode('wrap-v1')) },
    hk,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
const wrapAad = (c: WrapContext) => buf(te.encode(`wrap|${c.channelId}|${c.epoch}|${c.recipientId}|${c.wrapperId}`));

/** A fresh conversation key: the raw bytes (to wrap for everybody) and the key to use. */
export async function newConversationKey(): Promise<{ raw: Uint8Array; key: Key }> {
  const raw = random(32);
  return { raw, key: await subtle().importKey('raw', buf(raw), 'AES-GCM', false, ['encrypt', 'decrypt']) };
}

/** Encrypt the conversation key for one person (works for oneself too: ECDH with one's own public key). */
export async function wrapFor(myPrivate: Key, recipientPublic: string, raw: Uint8Array, c: WrapContext): Promise<string> {
  const iv = random(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: wrapAad(c) }, await wrappingKey(myPrivate, recipientPublic, c), buf(raw));
  return seal(iv, ct);
}

export async function unwrap(myPrivate: Key, wrapperPublic: string, wrapped: string, c: WrapContext): Promise<Key> {
  const { iv, ct } = unseal(wrapped);
  const raw = await subtle().decrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: wrapAad(c) }, await wrappingKey(myPrivate, wrapperPublic, c), buf(ct));
  return subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// ---- messages ---------------------------------------------------------------------------------------------------------

export interface MessageContext {
  channelId: string;
  epoch: number;
  senderId: string;
}
const msgAad = (c: MessageContext) => buf(te.encode(`msg|v1|${c.channelId}|${c.epoch}|${c.senderId}`));

export async function encryptText(key: Key, text: string, c: MessageContext): Promise<string> {
  const iv = random(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: msgAad(c) }, key, buf(te.encode(JSON.stringify({ t: text }))));
  return seal(iv, ct);
}

export async function decryptText(key: Key, sealed: string, c: MessageContext): Promise<string> {
  const { iv, ct } = unseal(sealed);
  const plain = await subtle().decrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: msgAad(c) }, key, buf(ct));
  const v = JSON.parse(td.decode(plain)) as { t?: unknown };
  if (typeof v.t !== 'string') throw new Error('unknown message format');
  return v.t;
}

// ---- recovery key and backup -----------------------------------------------------------------------------------------

/** Letters and digits that cannot be mistaken for each other (no 0/O, 1/I/L, U). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/** 32 characters in groups of four, about 157 bits of randomness. */
export function generateRecoveryKey(): string {
  const bytes = random(32);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out.match(/.{4}/g)!.join('-');
}

export const normalizeRecoveryKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface Backup {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
  kind: 'recovery-key' | 'passphrase';
}

const secretBytes = (secret: string, kind: Backup['kind']) => te.encode(kind === 'recovery-key' ? normalizeRecoveryKey(secret) : secret.normalize('NFC'));

async function backupKey(secret: string, kind: Backup['kind'], salt: Uint8Array, iterations: number): Promise<Key> {
  const base = await subtle().importKey('raw', buf(secretBytes(secret, kind)), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: buf(salt), iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const backupAad = (userId: string) => buf(te.encode(`backup|v1|${userId}`));

export async function lockBackup(pkcs8: Uint8Array, secret: string, kind: Backup['kind'], userId: string, iterations = PBKDF2_ITERATIONS): Promise<Backup> {
  const salt = random(16);
  const iv = random(12);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: buf(iv), additionalData: backupAad(userId) }, await backupKey(secret, kind, salt, iterations), buf(pkcs8));
  return { v: 1, kdf: 'PBKDF2-SHA256', iterations, salt: toB64(salt), iv: toB64(iv), ciphertext: toB64(new Uint8Array(ct)), kind };
}

/** Throws when the recovery key or passphrase is wrong. */
export async function openBackup(b: Backup, secret: string, userId: string): Promise<Uint8Array> {
  const key = await backupKey(secret, b.kind, fromB64(b.salt), b.iterations);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: buf(fromB64(b.iv)), additionalData: backupAad(userId) }, key, buf(fromB64(b.ciphertext))));
}

// ---- safety numbers ---------------------------------------------------------------------------------------------------

/**
 * The same 60 digits on both people's screens when each sees the other's real key. Different digits mean someone
 * (possibly the server) handed out a different key.
 */
export async function safetyNumber(a: { id: string; publicKey: string }, b: { id: string; publicKey: string }): Promise<string> {
  const [x, y] = [a, b].sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  const digest = new Uint8Array(await subtle().digest('SHA-512', buf(te.encode(`kenareham-safety-v1|${x.id}|${x.publicKey}|${y.id}|${y.publicKey}`))));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    const n = ((digest[i * 4] << 24) | (digest[i * 4 + 1] << 16) | (digest[i * 4 + 2] << 8) | digest[i * 4 + 3]) >>> 0;
    groups.push(String(n % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}

/** A short stable label of a public key, to notice when someone's key changes. */
export async function fingerprint(publicKey: string): Promise<string> {
  const d = new Uint8Array(await subtle().digest('SHA-256', buf(fromB64(publicKey))));
  return Array.from(d.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}
