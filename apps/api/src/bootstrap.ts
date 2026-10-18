import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Config } from './config';
import type { AppContext } from './context';
import { Keyring } from './crypto';
import { openDb, type DbHandle } from './db/client';
import { MemoryKV, RedisKV, type KV } from './kv';
import { noopRealtime } from './realtime-types';
import { LiveKitAdmin } from './livekit';
import { createLogs, errFields, type Logs } from './logging';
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

/** Redis connection trouble repeats every second while it is down: say it once per half minute. */
function redisEvents(logs: Logs) {
  let lastErrorAt = 0;
  return (event: 'ready' | 'error' | 'close' | 'reconnecting', detail?: string) => {
    if (event === 'ready') return logs.app.info('redis.ready');
    if (event === 'close') return logs.app.warn('redis.closed');
    if (Date.now() - lastErrorAt < 30_000) return;
    lastErrorAt = Date.now();
    logs.app.error(event === 'error' ? 'redis.error' : 'redis.reconnecting', { detail });
  };
}

export interface Runtime {
  ctx: AppContext;
  close(): Promise<void>;
}

export async function createRuntime(config: Config, overrides: { dbHandle?: DbHandle; kv?: KV; logs?: Logs } = {}): Promise<Runtime> {
  const logs = overrides.logs ?? createLogs({ dir: config.logDir, level: config.logLevel, stdout: config.env !== 'test', maxBytes: config.logMaxBytes, keep: config.logKeep });
  const handle = overrides.dbHandle ?? (await openDb(config, (err) => logs.app.error('database.pool_error', errFields(err))));
  await handle.migrate();
  const kv = overrides.kv ?? (config.redisUrl ? new RedisKV(config.redisUrl, config.redisPassword, redisEvents(logs)) : new MemoryKV());
  const ctx: AppContext = {
    config,
    logs,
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
    pushSender: new WebPushSender((info) => logs.push.warn('send_error', info)),
    setup: { token: null },
  };
  return {
    ctx,
    async close() {
      await kv.close();
      await handle.close();
      logs.close();
    },
  };
}
