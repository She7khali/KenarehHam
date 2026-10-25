import type { Key } from '@kenareham/shared/src/e2ee';

/**
 * Where this browser keeps the person's private key: IndexedDB, as a non-extractable CryptoKey (scripts can use it but
 * cannot read its bytes). Removed on sign-out. When IndexedDB is not available (some private windows) the key lives in
 * memory only, so it has to be unlocked again after a reload.
 */
export interface DeviceKey {
  userId: string;
  publicKey: string;
  keyVersion: number;
  privateKey: Key;
}

const DB = 'kenareham-e2ee';
const STORE = 'identity';
const memory = new Map<string, DeviceKey>();

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'userId' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadDeviceKey(userId: string): Promise<DeviceKey | null> {
  try {
    return ((await run<DeviceKey | undefined>('readonly', (s) => s.get(userId))) ?? memory.get(userId)) || null;
  } catch {
    return memory.get(userId) ?? null;
  }
}

/** True when the key was written to IndexedDB (it survives a reload), false when it is only in memory. */
export async function saveDeviceKey(k: DeviceKey): Promise<boolean> {
  memory.set(k.userId, k);
  try {
    await run('readwrite', (s) => s.put(k));
    return true;
  } catch {
    return false;
  }
}

export async function deleteDeviceKey(userId: string): Promise<void> {
  memory.delete(userId);
  try {
    await run('readwrite', (s) => s.delete(userId));
  } catch {
    /* nothing stored */
  }
}

/** Sign-out: no key stays behind on this device. */
export async function forgetAllDeviceKeys(): Promise<void> {
  memory.clear();
  try {
    await run('readwrite', (s) => s.clear());
  } catch {
    /* nothing stored */
  }
}

// ---- other people's keys as this browser has seen them (key-change warnings, verified safety numbers) ----------------

interface Seen {
  /** the public key first seen (or accepted after a change) for each person */
  seen: Record<string, string>;
  /** the public key the person compared safety numbers for */
  verified: Record<string, string>;
}

const seenKey = (me: string) => `kenareham.e2ee.seen.${me}`;

export function readSeen(me: string): Seen {
  try {
    const v = JSON.parse(localStorage.getItem(seenKey(me)) ?? '{}') as Partial<Seen>;
    return { seen: v.seen ?? {}, verified: v.verified ?? {} };
  } catch {
    return { seen: {}, verified: {} };
  }
}

export function writeSeen(me: string, s: Seen): void {
  try {
    localStorage.setItem(seenKey(me), JSON.stringify(s));
  } catch {
    /* storage blocked: warnings simply start over */
  }
}
