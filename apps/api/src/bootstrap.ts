import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Config } from './config';
import type { AppContext } from './context';
import { Keyring } from './crypto';
import { openDb, type DbHandle } from './db/client';
import { MemoryKV, RedisKV, type KV } from './kv';
import { noopRealtime } from './realtime-types';
import { LiveKitAdmin } from './livekit';
import { WebPushSender } from './push';
import { ClamdScanner } from './scanner';
import { BlobStore } from './storage';
import { PasswordHasher } from './security/password';
import { SessionService } from './security/sessions';

export function readVersion(): string {
  try {
    return JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

export interface Runtime {
  ctx: AppContext;
  close(): Promise<void>;
}

export async function createRuntime(config: Config, overrides: { dbHandle?: DbHandle; kv?: KV } = {}): Promise<Runtime> {
  const handle = overrides.dbHandle ?? (await openDb(config));
  await handle.migrate();
  const kv = overrides.kv ?? (config.redisUrl ? new RedisKV(config.redisUrl, config.redisPassword) : new MemoryKV());
  const ctx: AppContext = {
    config,
    db: handle.db,
    kv,
    keyring: new Keyring(config.masterKeys),
    sessions: new SessionService(kv, config.session),
    hasher: new PasswordHasher(config.argon),
    now: Date.now,
    rt: noopRealtime,
    blobs: new BlobStore(config.uploadDir),
    voiceAdmin: config.livekit ? new LiveKitAdmin(config.livekit.apiUrl, config.livekit.apiKey, config.livekit.apiSecret) : null,
    scanner: config.clamav ? new ClamdScanner(config.clamav.host, config.clamav.port) : null,
    pushSender: new WebPushSender(),
    setup: { token: null },
  };
  return {
    ctx,
    async close() {
      await kv.close();
      await handle.close();
    },
  };
}
