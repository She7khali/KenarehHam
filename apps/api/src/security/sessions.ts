import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { KV } from '../kv';
import { sha256Hex } from '../lib/ids';

export interface SessionRecord {
  sid: string;
  userId: string;
  secretHash: string;
  createdAt: number;
  lastSeenAt: number;
  ip: string;
  userAgent: string;
}

export interface SessionInfo {
  sid: string;
  createdAt: number;
  lastSeenAt: number;
  ip: string;
  userAgent: string;
}

const TOUCH_INTERVAL_MS = 60_000;

/**
 * Opaque server-side sessions. Cookie value = "<sid>.<secret>"; only a hash of the secret is stored,
 * so a leaked Redis dump cannot be replayed as a cookie. Idle timeout slides; absolute timeout does not.
 */
export class SessionService {
  /** Called whenever a session is revoked (lets the realtime layer drop its sockets). */
  onRevoke?: (userId: string, sid: string) => void;

  constructor(
    private kv: KV,
    private opts: { idleSec: number; absoluteSec: number },
    private now: () => number = Date.now,
  ) {}

  private key(sid: string) {
    return `sess:${sid}`;
  }
  private userKey(userId: string) {
    return `user-sess:${userId}`;
  }

  async create(userId: string, meta: { ip: string; userAgent: string }): Promise<{ token: string; record: SessionRecord }> {
    const sid = randomBytes(12).toString('base64url');
    const secret = randomBytes(32).toString('base64url');
    const t = this.now();
    const record: SessionRecord = {
      sid,
      userId,
      secretHash: sha256Hex(secret),
      createdAt: t,
      lastSeenAt: t,
      ip: meta.ip,
      userAgent: meta.userAgent.slice(0, 200),
    };
    await this.kv.set(this.key(sid), JSON.stringify(record), this.opts.idleSec);
    await this.kv.sadd(this.userKey(userId), sid);
    return { token: `${sid}.${secret}`, record };
  }

  async validate(token: string | undefined): Promise<SessionRecord | null> {
    if (!token) return null;
    const dot = token.indexOf('.');
    if (dot < 1) return null;
    const sid = token.slice(0, dot);
    const secret = token.slice(dot + 1);
    const raw = await this.kv.get(this.key(sid));
    if (!raw) return null;
    const rec = JSON.parse(raw) as SessionRecord;

    const a = Buffer.from(sha256Hex(secret));
    const b = Buffer.from(rec.secretHash);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    const t = this.now();
    if (t - rec.createdAt > this.opts.absoluteSec * 1000) {
      await this.revoke(rec.userId, sid);
      return null;
    }
    if (t - rec.lastSeenAt > TOUCH_INTERVAL_MS) {
      rec.lastSeenAt = t;
      const remaining = Math.max(1, Math.floor(this.opts.absoluteSec - (t - rec.createdAt) / 1000));
      await this.kv.set(this.key(sid), JSON.stringify(rec), Math.min(this.opts.idleSec, remaining));
    }
    return rec;
  }

  async list(userId: string): Promise<SessionInfo[]> {
    const sids = await this.kv.smembers(this.userKey(userId));
    const out: SessionInfo[] = [];
    for (const sid of sids) {
      const raw = await this.kv.get(this.key(sid));
      if (!raw) {
        await this.kv.srem(this.userKey(userId), sid); // expired: prune index
        continue;
      }
      const r = JSON.parse(raw) as SessionRecord;
      out.push({ sid: r.sid, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt, ip: r.ip, userAgent: r.userAgent });
    }
    return out.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  /** Is this login session still valid? (used to stop push notifications to a device whose login expired) */
  async isLive(sid: string): Promise<boolean> {
    return (await this.kv.get(this.key(sid))) !== null;
  }

  async revoke(userId: string, sid: string): Promise<void> {
    await this.kv.del(this.key(sid));
    await this.kv.srem(this.userKey(userId), sid);
    this.onRevoke?.(userId, sid);
  }

  async revokeAll(userId: string, exceptSid?: string): Promise<number> {
    const sids = await this.kv.smembers(this.userKey(userId));
    let n = 0;
    for (const sid of sids) {
      if (sid === exceptSid) continue;
      await this.revoke(userId, sid);
      n++;
    }
    return n;
  }
}
