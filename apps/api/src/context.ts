import type { Config } from './config';
import type { Keyring } from './crypto';
import type { Db } from './db/client';
import type { KV } from './kv';
import type { Realtime } from './realtime-types';
import type { PasswordHasher } from './security/password';
import type { SessionService } from './security/sessions';

export interface AppContext {
  config: Config;
  db: Db;
  kv: KV;
  keyring: Keyring;
  sessions: SessionService;
  hasher: PasswordHasher;
  now: () => number;
  /** Socket.IO layer; a no-op until buildApp attaches it. */
  rt: Realtime;
  /** One-time first-admin setup token; null once an owner exists. */
  setup: { token: string | null };
}

export interface ReqMeta {
  ip: string;
  userAgent: string;
}
