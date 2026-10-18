import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

type Env = Record<string, string | undefined>;

/** Reads NAME, or the contents of the file named by NAME_FILE (Docker secrets). */
export function readSecret(env: Env, name: string): string | undefined {
  const file = env[`${name}_FILE`];
  if (file) return readFileSync(file, 'utf8').trim();
  return env[name];
}

export interface Config {
  env: 'production' | 'development' | 'test';
  host: string;
  port: number;
  /** Exact browser origin of the web app, e.g. https://chat.example.com */
  publicOrigin: string;
  cookieSecure: boolean;
  /** how many reverse proxies sit in front (Caddy = 1): only that many X-Forwarded-For hops are believed; 0 = none */
  trustProxy: number;
  /** requests per minute from one IP address, all routes together */
  globalRatePerMin: number;
  /** undefined -> embedded PGlite (development only) */
  databaseUrl?: string;
  databasePassword?: string;
  /** directory for embedded PGlite; undefined -> in-memory */
  dataDir?: string;
  /** undefined -> in-memory KV (development only) */
  redisUrl?: string;
  redisPassword?: string;
  /** where encrypted uploads are stored */
  uploadDir: string;
  /** clamd address when antivirus scanning is available */
  clamav?: { host: string; port: number };
  /** LiveKit (voice and video); undefined -> voice is switched off */
  livekit?: {
    /** address browsers connect to (wss://<domain>; LiveKit adds /rtc) */
    url: string;
    /** address the API uses for RoomService calls (internal, not public) */
    apiUrl: string;
    apiKey: string;
    apiSecret: string;
  };
  /** folder where the backup tool leaves its status file (mounted read-only); undefined -> not shown */
  statusDir?: string;
  /** background maintenance (retention, upload cleanup); disabled in tests */
  jobsEnabled: boolean;
  masterKeys: Record<number, Buffer>;
  /** true when the master key was generated for this process (data will be unreadable after restart) */
  ephemeralMasterKey: boolean;
  session: { idleSec: number; absoluteSec: number };
  argon: { memoryCost: number; timeCost: number };
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  /** folder for the per-category log files (docs/LOGGING.md); undefined -> container log only */
  logDir?: string;
  logMaxBytes: number;
  /** files kept per category (the current one plus older ones) */
  logKeep: number;
  version: string;
}

function logLevelOf(raw: string | undefined, fallback: Config['logLevel']): Config['logLevel'] {
  const v = (raw ?? '').toLowerCase();
  return v === 'debug' || v === 'info' || v === 'warn' || v === 'error' || v === 'silent' ? v : fallback;
}

/** TRUST_PROXY: a number of hops, true (= 1), false (= 0). Default: 1 in production (Caddy), 0 otherwise. */
function trustHops(raw: string | undefined, prod: boolean): number {
  if (raw === undefined || raw === '') return prod ? 1 : 0;
  if (raw === 'true') return 1;
  if (raw === 'false') return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : prod ? 1 : 0;
}

export function loadConfig(env: Env = process.env, version = '0.0.0'): Config {
  const nodeEnv = env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development';
  const prod = nodeEnv === 'production';

  const publicOrigin = (env.PUBLIC_ORIGIN ?? 'http://localhost:5173').replace(/\/+$/, '');
  const cookieSecure = env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : prod;

  const lkKey = readSecret(env, 'LIVEKIT_API_KEY');
  const lkSecret = readSecret(env, 'LIVEKIT_API_SECRET');

  const databaseUrl = env.DATABASE_URL || undefined;
  const redisUrl = env.REDIS_URL || undefined;

  const masterHex = readSecret(env, 'MASTER_KEY');
  let masterKey: Buffer;
  let ephemeral = false;
  if (masterHex) {
    if (!/^[0-9a-fA-F]{64}$/.test(masterHex)) throw new Error('MASTER_KEY must be 64 hex characters (32 bytes)');
    masterKey = Buffer.from(masterHex, 'hex');
  } else {
    masterKey = randomBytes(32);
    ephemeral = true;
  }

  if (prod) {
    const problems: string[] = [];
    if (!databaseUrl) problems.push('DATABASE_URL is required in production');
    if (!redisUrl) problems.push('REDIS_URL is required in production');
    if (ephemeral) problems.push('MASTER_KEY (or MASTER_KEY_FILE) is required in production');
    if (!cookieSecure) problems.push('COOKIE_SECURE must be true in production');
    if (!publicOrigin.startsWith('https://')) problems.push('PUBLIC_ORIGIN must be https:// in production');
    if (problems.length) throw new Error(`Refusing to start with an insecure configuration:\n - ${problems.join('\n - ')}`);
  }

  return {
    env: nodeEnv,
    host: env.HOST ?? (prod ? '0.0.0.0' : '127.0.0.1'),
    port: Number(env.PORT ?? 3000),
    publicOrigin,
    cookieSecure,
    trustProxy: trustHops(env.TRUST_PROXY, prod),
    globalRatePerMin: Math.max(60, Number(env.GLOBAL_RATE_PER_MIN ?? 600)),
    databaseUrl,
    databasePassword: readSecret(env, 'DB_PASSWORD'),
    dataDir: env.DATA_DIR || undefined,
    redisUrl,
    redisPassword: readSecret(env, 'REDIS_PASSWORD'),
    uploadDir: env.UPLOAD_DIR ?? (prod ? '/data/uploads' : './data/uploads'),
    livekit: lkKey && lkSecret ? { url: env.LIVEKIT_URL || publicOrigin.replace(/^http/, 'ws'), apiUrl: env.LIVEKIT_API_URL || (prod ? 'http://caddy:8081' : 'http://127.0.0.1:7880'), apiKey: lkKey, apiSecret: lkSecret } : undefined,
    clamav: env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, port: Number(env.CLAMAV_PORT ?? 3310) } : undefined,
    statusDir: env.STATUS_DIR || undefined,
    jobsEnabled: nodeEnv !== 'test' && env.JOBS !== 'off',
    masterKeys: { 0: masterKey },
    ephemeralMasterKey: ephemeral,
    session: {
      idleSec: Number(env.SESSION_IDLE_SEC ?? 7 * 24 * 3600),
      absoluteSec: Number(env.SESSION_ABSOLUTE_SEC ?? 30 * 24 * 3600),
    },
    argon: {
      // OWASP minimum for Argon2id: 19 MiB, t=2, p=1
      memoryCost: Number(env.ARGON_MEMORY_KIB ?? 19456),
      timeCost: Number(env.ARGON_TIME_COST ?? 2),
    },
    logLevel: logLevelOf(env.LOG_LEVEL, nodeEnv === 'test' ? 'silent' : 'info'),
    logDir: env.LOG_DIR || (prod ? '/var/log/kenareham' : undefined),
    logMaxBytes: Math.max(1, Number(env.LOG_MAX_MB ?? 10)) * 1024 * 1024,
    logKeep: Math.min(30, Math.max(2, Math.floor(Number(env.LOG_KEEP ?? 5)) || 5)),
    version,
  };
}
