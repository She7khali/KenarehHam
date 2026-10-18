import { Redis } from 'ioredis';

/** Minimal key-value surface the app needs. Redis in production, memory in tests/dev. */
export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
  /** Increment (creating at 1 with the given TTL if absent). Returns the new value. */
  incr(key: string, ttlSecIfNew: number): Promise<number>;
  /** Remaining TTL in seconds; -2 missing, -1 no expiry. */
  ttl(key: string): Promise<number>;
  expire(key: string, ttlSec: number): Promise<void>;
  sadd(key: string, member: string): Promise<void>;
  srem(key: string, member: string): Promise<void>;
  smembers(key: string): Promise<string[]>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export class MemoryKV implements KV {
  private data = new Map<string, { v: string; exp: number | null }>();
  private sets = new Map<string, Set<string>>();

  constructor(private now: () => number = Date.now) {}

  /** Drop everything (test convenience). */
  flush() {
    this.data.clear();
    this.sets.clear();
  }

  private live(key: string) {
    const e = this.data.get(key);
    if (!e) return undefined;
    if (e.exp !== null && e.exp <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  async get(key: string) {
    return this.live(key)?.v ?? null;
  }
  async set(key: string, value: string, ttlSec?: number) {
    this.data.set(key, { v: value, exp: ttlSec ? this.now() + ttlSec * 1000 : null });
  }
  async del(...keys: string[]) {
    for (const k of keys) {
      this.data.delete(k);
      this.sets.delete(k);
    }
  }
  async incr(key: string, ttlSecIfNew: number) {
    const e = this.live(key);
    if (!e) {
      this.data.set(key, { v: '1', exp: this.now() + ttlSecIfNew * 1000 });
      return 1;
    }
    e.v = String(Number(e.v) + 1);
    return Number(e.v);
  }
  async ttl(key: string) {
    const e = this.live(key);
    if (!e) return -2;
    if (e.exp === null) return -1;
    return Math.ceil((e.exp - this.now()) / 1000);
  }
  async expire(key: string, ttlSec: number) {
    const e = this.live(key);
    if (e) e.exp = this.now() + ttlSec * 1000;
  }
  async sadd(key: string, member: string) {
    if (!this.sets.has(key)) this.sets.set(key, new Set());
    this.sets.get(key)!.add(member);
  }
  async srem(key: string, member: string) {
    this.sets.get(key)?.delete(member);
  }
  async smembers(key: string) {
    return [...(this.sets.get(key) ?? [])];
  }
  async ping() {
    return true;
  }
  async close() {}
}

export class RedisKV implements KV {
  private r: Redis;

  /** `onEvent` hears about connection trouble (error, reconnecting, ready), so it can be logged */
  constructor(url: string, password?: string, onEvent?: (event: 'ready' | 'error' | 'close' | 'reconnecting', detail?: string) => void) {
    this.r = new Redis(url, { password, maxRetriesPerRequest: 2, lazyConnect: false });
    this.r.on('ready', () => onEvent?.('ready'));
    this.r.on('error', (e: Error) => onEvent?.('error', e.message));
    this.r.on('close', () => onEvent?.('close'));
    this.r.on('reconnecting', () => onEvent?.('reconnecting'));
  }

  async get(key: string) {
    return this.r.get(key);
  }
  async set(key: string, value: string, ttlSec?: number) {
    if (ttlSec) await this.r.set(key, value, 'EX', ttlSec);
    else await this.r.set(key, value);
  }
  async del(...keys: string[]) {
    if (keys.length) await this.r.del(...keys);
  }
  async incr(key: string, ttlSecIfNew: number) {
    // INCR then set TTL only when the key was just created: atomic enough because
    // a crash between the two only leaves a counter without TTL, which we repair below.
    const n = await this.r.incr(key);
    if (n === 1) await this.r.expire(key, ttlSecIfNew);
    else if ((await this.r.ttl(key)) === -1) await this.r.expire(key, ttlSecIfNew);
    return n;
  }
  async ttl(key: string) {
    return this.r.ttl(key);
  }
  async expire(key: string, ttlSec: number) {
    await this.r.expire(key, ttlSec);
  }
  async sadd(key: string, member: string) {
    await this.r.sadd(key, member);
  }
  async srem(key: string, member: string) {
    await this.r.srem(key, member);
  }
  async smembers(key: string) {
    return this.r.smembers(key);
  }
  async ping() {
    return (await this.r.ping()) === 'PONG';
  }
  async close() {
    this.r.disconnect();
  }
}
