import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';
import type { Keyring } from './crypto';

/**
 * Encrypted backup files (".knb").
 *
 * A backup holds usernames, password hashes, audit history and every encrypted file, so it must be unreadable and
 * tamper-evident wherever it is stored. It is encrypted with AES-256-GCM using a key derived from the server's master
 * key (the one thing that already has to be kept safe), so restoring needs nothing else.
 *
 *   header : "KNB1" | key id (1 byte) | salt (16 bytes)
 *   chunks : length (4 bytes, big endian; top bit = last chunk) | AES-GCM ciphertext + tag (up to 1 MiB + 16)
 *
 * Every chunk has its own nonce (a counter), and its authentication covers the header and its length field, so
 * chunks cannot be reordered, dropped from the middle, or the file silently cut short: a file without its marked last
 * chunk is rejected. Data is processed as a stream, so a backup of many gigabytes needs no memory.
 */

const MAGIC = Buffer.from('KNB1');
const SALT_LEN = 16;
const HEADER_LEN = MAGIC.length + 1 + SALT_LEN;
const TAG_LEN = 16;
export const CHUNK = 1024 * 1024;
const FINAL_BIT = 0x80000000;

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

const WRONG = 'This is not a Kenareham backup, it is damaged or incomplete, or it was made with a different master key.';

function nonceFor(counter: number): Buffer {
  const n = Buffer.alloc(12);
  n.writeBigUInt64BE(BigInt(counter), 4);
  return n;
}

/** Encrypts whatever is written to it. */
export function sealStream(keyring: Keyring): Transform {
  const keyId = keyring.currentKeyId;
  const salt = randomBytes(SALT_LEN);
  const header = Buffer.concat([MAGIC, Buffer.from([keyId]), salt]);
  const key = keyring.fileKey('backup', salt, keyId);
  let pending: Buffer = Buffer.alloc(0);
  let counter = 0;
  let started = false;

  const chunk = (plain: Buffer, final: boolean): Buffer => {
    const lenField = Buffer.alloc(4);
    lenField.writeUInt32BE(((plain.length + TAG_LEN) | (final ? FINAL_BIT : 0)) >>> 0);
    const cipher = createCipheriv('aes-256-gcm', key, nonceFor(counter++));
    cipher.setAAD(Buffer.concat([header, lenField]));
    const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    return Buffer.concat([lenField, ct]);
  };

  return new Transform({
    transform(data: Buffer, _enc, cb: TransformCallback) {
      if (!started) {
        this.push(header);
        started = true;
      }
      pending = pending.length ? Buffer.concat([pending, data]) : data;
      // keep at least one byte back, so the last chunk can always be marked as the last
      while (pending.length > CHUNK) {
        this.push(chunk(pending.subarray(0, CHUNK), false));
        pending = pending.subarray(CHUNK);
      }
      cb();
    },
    flush(cb: TransformCallback) {
      if (!started) this.push(header);
      this.push(chunk(pending, true));
      cb();
    },
  });
}

/** Decrypts and verifies. Emits an error (and no further data) as soon as anything does not check out. */
export function openStream(keyring: Keyring): Transform {
  let buf: Buffer = Buffer.alloc(0);
  let header: Buffer | null = null;
  let key: Buffer | null = null;
  let counter = 0;
  let finalSeen = false;

  const fail = (t: Transform, cb: TransformCallback) => cb(new BackupFormatError(WRONG));

  return new Transform({
    transform(data: Buffer, _enc, cb: TransformCallback) {
      buf = buf.length ? Buffer.concat([buf, data]) : data;
      try {
        if (!header) {
          if (buf.length < HEADER_LEN) return cb();
          header = Buffer.from(buf.subarray(0, HEADER_LEN));
          if (!header.subarray(0, MAGIC.length).equals(MAGIC)) return fail(this, cb);
          key = keyring.fileKey('backup', header.subarray(MAGIC.length + 1), header[MAGIC.length]);
          buf = buf.subarray(HEADER_LEN);
        }
        for (;;) {
          if (finalSeen) {
            if (buf.length > 0) return fail(this, cb); // bytes after the last chunk
            return cb();
          }
          if (buf.length < 4) return cb();
          const lenField = buf.readUInt32BE(0);
          const final = (lenField & FINAL_BIT) !== 0;
          const ctLen = lenField & ~FINAL_BIT;
          if (ctLen < TAG_LEN || ctLen > CHUNK + TAG_LEN) return fail(this, cb);
          if (buf.length < 4 + ctLen) return cb();
          const body = buf.subarray(4, 4 + ctLen);
          const decipher = createDecipheriv('aes-256-gcm', key!, nonceFor(counter++));
          decipher.setAAD(Buffer.concat([header, buf.subarray(0, 4)]));
          decipher.setAuthTag(body.subarray(ctLen - TAG_LEN));
          const plain = Buffer.concat([decipher.update(body.subarray(0, ctLen - TAG_LEN)), decipher.final()]);
          buf = buf.subarray(4 + ctLen);
          if (plain.length) this.push(plain);
          if (final) finalSeen = true;
        }
      } catch {
        return fail(this, cb);
      }
    },
    flush(cb: TransformCallback) {
      if (!finalSeen) return fail(this, cb); // cut short, or empty
      cb();
    },
  });
}
