import { randomBytes, randomInt, createHash } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Time-sortable 26-char ID (ULID layout: 48-bit ms timestamp + 80 random bits). */
export function newId(now: number = Date.now()): string {
  let t = now;
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let r = BigInt('0x' + randomBytes(10).toString('hex'));
  let rand = '';
  for (let i = 0; i < 16; i++) {
    rand = CROCKFORD[Number(r & 31n)] + rand;
    r >>= 5n;
  }
  return time + rand;
}

/** Human-friendly random code from the Crockford alphabet (no I, L, O, U). */
export function randomCode(groups: number, groupLen: number, prefix?: string): string {
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) {
    let s = '';
    for (let i = 0; i < groupLen; i++) s += CROCKFORD[randomInt(32)];
    parts.push(s);
  }
  return (prefix ? prefix + '-' : '') + parts.join('-');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Normalizes user-typed codes: trims, uppercases, maps look-alikes (O->0, I/L->1). */
export function normalizeCode(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}
