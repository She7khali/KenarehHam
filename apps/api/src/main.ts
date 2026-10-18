import { buildApp } from './app';
import { createRuntime, readVersion } from './bootstrap';
import { loadConfig } from './config';
import { startJobs } from './jobs';
import { createLogs, errFields, silentLogs, type Logs } from './logging';
import { initSetupToken } from './services/setup';

// The logger exists before anything else so that a failure while starting is written down too.
let logs: Logs = silentLogs;

async function main() {
  const config = loadConfig(process.env, readVersion());
  logs = createLogs({ dir: config.logDir, level: config.logLevel, stdout: true, maxBytes: config.logMaxBytes, keep: config.logKeep });
  logs.app.info('starting', {
    version: config.version,
    node: process.version,
    env: config.env,
    origin: config.publicOrigin,
    database: config.databaseUrl ? 'postgres' : 'embedded (development)',
    redis: config.redisUrl ? 'redis' : 'in memory (development)',
    voice: config.livekit ? 'configured' : 'off',
    antivirus: config.clamav ? `${config.clamav.host}:${config.clamav.port}` : 'off',
    log_dir: logs.dir ?? 'none (container log only)',
    log_level: config.logLevel,
    trust_proxy_hops: config.trustProxy,
  });
  if (logs.problem()) logs.app.warn('log_files_unavailable', { why: logs.problem() });

  const { ctx, close } = await createRuntime(config, { logs });
  const app = await buildApp(ctx);

  if (config.ephemeralMasterKey) {
    logs.app.warn('master_key_temporary', { note: 'MASTER_KEY not set: using a temporary key. Encrypted data will be unreadable after restart (development only).' });
  }
  if (config.env !== 'production' && !config.databaseUrl) logs.app.warn('embedded_database', { note: 'Using the embedded development database (PGlite).' });

  const setupToken = await initSetupToken(ctx);
  if (setupToken) {
    // Intentionally printed once at startup: this is how the owner proves they control the server.
    // (It goes to the console only: never into a log file.)
    const url = `${config.publicOrigin}/setup`;
    // eslint-disable-next-line no-console
    console.log(`\n  Kenareham first-time setup\n  Open ${url} and enter this one-time token:\n\n    ${setupToken}\n`);
    logs.app.info('setup_token_created', { note: 'no owner account yet; the token is shown by ./kenareham.sh token' });
  }

  const stopJobs = config.jobsEnabled ? startJobs(ctx) : () => {};

  const shutdown = async (signal: string) => {
    logs.app.info('stopping', { signal });
    stopJobs();
    await app.close();
    await close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
  logs.app.info('listening', { host: config.host, port: config.port });
}

/** The message plus every underlying cause (database drivers wrap the real reason), without stack traces. */
function describe(err: unknown): string {
  const parts: string[] = [];
  let e: unknown = err;
  for (let depth = 0; e && depth < 5; depth++) {
    const x = e as { message?: string; code?: string; cause?: unknown };
    parts.push(x.code ? `${x.message ?? String(e)} [${x.code}]` : (x.message ?? String(e)));
    e = x.cause;
  }
  return parts.join('\n  caused by: ');
}

// A crash is written to the error log (and flushed) before the process ends; the restart policy brings it back.
process.on('uncaughtException', (err) => {
  logs.error.error('uncaught_exception', errFields(err));
  logs.flush();
  // eslint-disable-next-line no-console
  console.error(describe(err));
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logs.error.error('unhandled_rejection', errFields(reason));
  logs.flush();
  // eslint-disable-next-line no-console
  console.error(describe(reason));
  process.exit(1);
});

main().catch((err) => {
  logs.app.error('start_failed', errFields(err));
  logs.flush();
  // eslint-disable-next-line no-console
  console.error(describe(err));
  process.exit(1);
});
