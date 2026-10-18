import type { Config } from './config';
import type { Keyring } from './crypto';
import type { Db } from './db/client';
import type { KV } from './kv';
import type { VoiceAdmin } from './livekit';
import type { Logs } from './logging';
import type { PushSender } from './push';
import type { Realtime } from './realtime-types';
import type { Scanner } from './scanner';
import type { PasswordHasher } from './security/password';
import type { BlobStore } from './storage';
import type { SessionService } from './security/sessions';

export interface AppContext {
  config: Config;
  /** per-category log files; see logging.ts */
  logs: Logs;
  db: Db;
  kv: KV;
  keyring: Keyring;
  sessions: SessionService;
  hasher: PasswordHasher;
  now: () => number;
  /** Socket.IO layer; a no-op until buildApp attaches it. */
  rt: Realtime;
  /** Encrypted upload storage. */
  blobs: BlobStore;
  /** Antivirus scanner, or null when none is configured. */
  scanner: Scanner | null;
  /** LiveKit RoomService client, or null when voice is not configured. */
  voiceAdmin: VoiceAdmin | null;
  /** Delivers web push messages to the browser vendors' push services. */
  pushSender: PushSender;
  /** One-time first-admin setup token; null once an owner exists. */
  setup: { token: string | null };
}

export interface ReqMeta {
  ip: string;
  userAgent: string;
}
