import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client';
import { RESERVED_USERNAMES } from '../lib/content';
import { settings, users, type User } from '../db/schema';

export const usernameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_.]{3,32}$/, '3-32 characters: letters, digits, "_" or "."')
  .refine((v) => !RESERVED_USERNAMES.has(v.toLowerCase()), 'This username is reserved.');
export const displayNameSchema = z.string().trim().min(1).max(48);
export const passwordSchema = z.string().max(256);

export function toUserDto(u: User) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role as 'owner' | 'admin' | 'user',
    status: u.status as 'active' | 'disabled' | 'deleted',
    locale: u.locale,
    totpEnabled: u.totpEnabled,
    mustChangePassword: u.mustChangePassword,
    canCreateServers: u.canCreateServers || u.role === 'admin' || u.role === 'owner',
    /** the stored switch itself (admins see this to toggle it) */
    canCreateServersFlag: u.canCreateServers,
    forceScan: u.forceScan,
    createdAt: u.createdAt.toISOString(),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  };
}
export type UserDto = ReturnType<typeof toUserDto>;

export async function getSetting<T>(db: Db, key: string, fallback: T): Promise<T> {
  const rows = await db.select().from(settings).where(eq(settings.key, key));
  return rows.length ? (rows[0].value as T) : fallback;
}

export async function putSetting(db: Db, key: string, value: unknown): Promise<void> {
  if (value === null) {
    // "no value" is the default of every setting: remove the row instead of storing a JSON null
    await db.delete(settings).where(eq(settings.key, key));
    return;
  }
  await db
    .insert(settings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

export async function userCount(db: Db): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(users);
  return Number(n);
}

/** Remove separators, uppercase and map look-alike characters; used for reset/recovery codes. */
export function codeKey(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}
