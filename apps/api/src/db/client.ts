import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import type { Config } from '../config';
import * as schema from './schema';

export type Db = PgDatabase<any, typeof schema>;

export interface DbHandle {
  db: Db;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

function migrationsFolder(): string {
  const candidates = [
    process.env.MIGRATIONS_DIR,
    fileURLToPath(new URL('../../drizzle', import.meta.url)), // src/db -> apps/api/drizzle
    fileURLToPath(new URL('../drizzle', import.meta.url)), // dist -> drizzle
    fileURLToPath(new URL('./drizzle', import.meta.url)),
  ].filter(Boolean) as string[];
  const found = candidates.find((p) => existsSync(p + '/meta/_journal.json'));
  if (!found) throw new Error(`Migrations folder not found (looked in: ${candidates.join(', ')})`);
  return found;
}

export async function openDb(cfg: Pick<Config, 'databaseUrl' | 'databasePassword' | 'dataDir' | 'env'>): Promise<DbHandle> {
  if (cfg.databaseUrl) {
    const pool = new pg.Pool({
      connectionString: cfg.databaseUrl,
      password: cfg.databasePassword,
      max: 10,
    });
    const db = drizzlePg(pool, { schema });
    return {
      db: db as unknown as Db,
      migrate: () => migratePg(db, { migrationsFolder: migrationsFolder() }),
      close: () => pool.end(),
    };
  }

  if (cfg.env === 'production') throw new Error('DATABASE_URL is required in production');

  // Embedded Postgres (WASM) for development and tests: no Docker needed.
  let PGlite;
  try {
    ({ PGlite } = await import('@electric-sql/pglite'));
  } catch {
    throw new Error('Set DATABASE_URL, or install @electric-sql/pglite for the embedded development database');
  }
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const client = new PGlite(cfg.dataDir);
  const db = drizzle(client, { schema });
  return {
    db: db as unknown as Db,
    migrate: () => migrate(db, { migrationsFolder: migrationsFolder() }),
    close: () => client.close(),
  };
}
