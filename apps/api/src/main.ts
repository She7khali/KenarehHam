import { buildApp } from './app';
import { createRuntime, readVersion } from './bootstrap';
import { loadConfig } from './config';
import { startJobs } from './jobs';
import { initSetupToken } from './services/setup';

async function main() {
  const config = loadConfig(process.env, readVersion());
  const { ctx, close } = await createRuntime(config);
  const app = await buildApp(ctx);

  if (config.ephemeralMasterKey) {
    app.log.warn('MASTER_KEY not set: using a temporary key. Encrypted data will be unreadable after restart (development only).');
  }
  if (config.env !== 'production' && !config.databaseUrl) app.log.warn('Using the embedded development database (PGlite).');

  const setupToken = await initSetupToken(ctx);
  if (setupToken) {
    // Intentionally printed once at startup: this is how the owner proves they control the server.
    const url = `${config.publicOrigin}/setup`;
    // eslint-disable-next-line no-console
    console.log(`\n  Kenareham first-time setup\n  Open ${url} and enter this one-time token:\n\n    ${setupToken}\n`);
  }

  const stopJobs = config.jobsEnabled ? startJobs(ctx, app.log) : () => {};

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    stopJobs();
    await app.close();
    await close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
