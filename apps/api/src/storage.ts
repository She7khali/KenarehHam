import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type BlobKind = 'file' | 'thumb';

/**
 * Encrypted file storage on local disk. Every blob has its own random AES-256 key (kept, wrapped by the
 * master key, in the database), so a copy of the upload folder alone reveals nothing.
 * File layout: nonce(12) | auth tag(16) | ciphertext. The AAD binds a blob to its id and kind.
 */
export class BlobStore {
  constructor(private dir: string) {}

  static newKey(): Buffer {
    return randomBytes(32);
  }

  private path(id: string, kind: BlobKind): string {
    // ULID tails are random, the head is a timestamp: shard on the tail for an even spread
    return join(this.dir, id.slice(-2), `${id}.${kind}`);
  }

  async put(id: string, kind: BlobKind, key: Buffer, plain: Buffer): Promise<void> {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(`att:${id}:${kind}`));
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    const out = Buffer.concat([nonce, cipher.getAuthTag(), ct]);
    const target = this.path(id, kind);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}`;
    await writeFile(tmp, out, { mode: 0o600 });
    await rename(tmp, target); // atomic: readers never see a half-written blob
  }

  async get(id: string, kind: BlobKind, key: Buffer): Promise<Buffer> {
    const raw = await readFile(this.path(id, kind));
    if (raw.length < 28) throw new Error('Corrupt blob');
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(`att:${id}:${kind}`));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  }

  async remove(id: string): Promise<void> {
    await Promise.all((['file', 'thumb'] as BlobKind[]).map((k) => rm(this.path(id, k), { force: true })));
  }

  /** Blob ids on disk whose file is older than `olderThanMs` (epoch ms; omit for all). For the orphan sweeper. */
  async listIds(olderThanMs?: number): Promise<string[]> {
    const ids = new Set<string>();
    let shards: string[] = [];
    try {
      shards = await readdir(this.dir);
    } catch {
      return [];
    }
    for (const shard of shards) {
      let files: string[] = [];
      try {
        files = await readdir(join(this.dir, shard));
      } catch {
        continue;
      }
      for (const f of files) {
        const m = /^([0-9A-Z]{26})\.(file|thumb)$/.exec(f);
        if (!m) continue;
        if (olderThanMs !== undefined) {
          try {
            if ((await stat(join(this.dir, shard, f))).mtimeMs > olderThanMs) continue; // too fresh: may still be in flight
          } catch {
            continue;
          }
        }
        ids.add(m[1]);
      }
    }
    return [...ids];
  }
}
