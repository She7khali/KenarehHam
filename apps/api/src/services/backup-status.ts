import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AppContext } from '../context';

/**
 * What the backup tool (./kenareham.sh backup) wrote to deploy/status/backup.json, mounted read-only into the API.
 * The API only reports it: backups themselves run on the host, where the database tools and the disk are.
 */
const fileSchema = z.object({
  ok: z.boolean(),
  at: z.string(),
  message: z.string().default(''),
  dir: z.string().default(''),
  bytes: z.number().default(0),
  seconds: z.number().default(0),
  copyError: z.string().default(''),
  scheduled: z.boolean().default(false),
  keep: z.number().default(14),
});

export interface BackupStatus {
  /** is the status folder mounted at all (installations from before 1.0 do not have it until updated) */
  configured: boolean;
  /** has a backup run ever been recorded */
  known: boolean;
  ok: boolean;
  /** ISO time of the last run, ok or not */
  at: string | null;
  /** hours since the last run */
  ageHours: number | null;
  message: string;
  dir: string;
  bytes: number;
  copyError: string;
  scheduled: boolean;
  keep: number;
}

const EMPTY: BackupStatus = { configured: true, known: false, ok: false, at: null, ageHours: null, message: '', dir: '', bytes: 0, copyError: '', scheduled: false, keep: 14 };

export async function readBackupStatus(ctx: AppContext): Promise<BackupStatus> {
  if (!ctx.config.statusDir) return { ...EMPTY, configured: false };
  try {
    const raw = JSON.parse(await readFile(join(ctx.config.statusDir, 'backup.json'), 'utf8'));
    const f = fileSchema.parse(raw);
    const t = Date.parse(f.at);
    return {
      configured: true,
      known: true,
      ok: f.ok,
      at: Number.isNaN(t) ? null : new Date(t).toISOString(),
      ageHours: Number.isNaN(t) ? null : Math.max(0, Math.round(((ctx.now() - t) / 3_600_000) * 10) / 10),
      message: f.message,
      dir: f.dir,
      bytes: f.bytes,
      copyError: f.copyError,
      scheduled: f.scheduled,
      keep: f.keep,
    };
  } catch {
    return EMPTY; // missing or unreadable: "no backup recorded"
  }
}
