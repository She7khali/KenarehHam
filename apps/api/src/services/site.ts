import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import type { User } from '../db/schema';
import { badRequest } from '../lib/errors';
import { newId } from '../lib/ids';
import { getSetting, putSetting } from './common';

/** What the owner can change about how the site looks and what everybody is told: name, welcome text, logo, announcement. */

export const DEFAULT_BRAND_NAME = 'Kenareham';
const NAME_MAX = 40;
const WELCOME_MAX = 300;
const ANNOUNCEMENT_MAX = 500;
const LOGO_MAX_INPUT = 2 * 1024 * 1024;

interface StoredLogo {
  /** base64 of a small WebP, re-encoded by the server */
  b64: string;
  version: number;
}

export interface Brand {
  name: string;
  welcome: string;
  /** changes whenever the logo does (use it as ?v= to refresh caches); null when there is no logo */
  logoVersion: number | null;
}

export async function getBrand(ctx: AppContext): Promise<Brand> {
  const logo = await getSetting<StoredLogo | null>(ctx.db, 'brand_logo', null);
  return {
    name: await getSetting<string>(ctx.db, 'brand_name', DEFAULT_BRAND_NAME),
    welcome: await getSetting<string>(ctx.db, 'brand_welcome', ''),
    logoVersion: logo?.version ?? null,
  };
}

const audit = (ctx: AppContext, actor: User, action: string, meta: Record<string, unknown> = {}) =>
  writeAudit(ctx.db, { actorId: actor.id, action, targetType: 'settings', targetId: 'brand', meta }, new Date(ctx.now()));

export async function setBrand(ctx: AppContext, actor: User, input: { name?: string; welcome?: string }): Promise<Brand> {
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 1 || name.length > NAME_MAX) throw badRequest('validation', `The name must be 1 to ${NAME_MAX} characters.`);
    await putSetting(ctx.db, 'brand_name', name);
  }
  if (input.welcome !== undefined) {
    const welcome = input.welcome.trim();
    if (welcome.length > WELCOME_MAX) throw badRequest('validation', `The welcome text can have ${WELCOME_MAX} characters at most.`);
    await putSetting(ctx.db, 'brand_welcome', welcome === '' ? null : welcome);
  }
  await audit(ctx, actor, 'brand.update', { name: input.name !== undefined, welcome: input.welcome !== undefined });
  return getBrand(ctx);
}

/** The logo is re-encoded (a small WebP, at most 256 px): whatever was uploaded, only a clean picture is stored and served. */
export async function setLogo(ctx: AppContext, actor: User, data: Buffer): Promise<Brand> {
  if (data.length === 0 || data.length > LOGO_MAX_INPUT) throw badRequest('logo_too_large', 'The logo must be an image of at most 2 MB.');
  const type = await fileTypeFromBuffer(data);
  if (!type || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type.mime)) throw badRequest('logo_type', 'The logo must be a PNG, JPEG, WebP or GIF picture.');
  let out: Buffer;
  try {
    out = await sharp(data, { failOn: 'error', limitInputPixels: 25_000_000 }).rotate().resize(256, 256, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
  } catch {
    throw badRequest('logo_type', 'That picture could not be read.');
  }
  await putSetting(ctx.db, 'brand_logo', { b64: out.toString('base64'), version: newVersion(ctx) } satisfies StoredLogo);
  await audit(ctx, actor, 'brand.logo_set');
  return getBrand(ctx);
}

export async function clearLogo(ctx: AppContext, actor: User): Promise<Brand> {
  await putSetting(ctx.db, 'brand_logo', null);
  await audit(ctx, actor, 'brand.logo_clear');
  return getBrand(ctx);
}

export async function getLogo(ctx: AppContext): Promise<Buffer | null> {
  const logo = await getSetting<StoredLogo | null>(ctx.db, 'brand_logo', null);
  return logo ? Buffer.from(logo.b64, 'base64') : null;
}

const newVersion = (ctx: AppContext) => Math.floor(ctx.now() / 1000);

// ---------------------------------------------------------------------------
// announcement: one message shown to everybody who is signed in
// ---------------------------------------------------------------------------

export interface Announcement {
  id: string;
  text: string;
  level: 'info' | 'warning';
  createdAt: string;
  expiresAt: string | null;
}

/** The announcement everybody sees right now, or null (none, or it has expired). */
export async function getAnnouncement(ctx: AppContext): Promise<Announcement | null> {
  const a = await getSetting<Announcement | null>(ctx.db, 'announcement', null);
  if (!a) return null;
  if (a.expiresAt && Date.parse(a.expiresAt) <= ctx.now()) return null;
  return a;
}

export async function setAnnouncement(ctx: AppContext, actor: User, input: { text: string; level: 'info' | 'warning'; expiresInHours: number | null }): Promise<Announcement> {
  const text = input.text.trim();
  if (text.length < 1 || text.length > ANNOUNCEMENT_MAX) throw badRequest('validation', `The announcement must be 1 to ${ANNOUNCEMENT_MAX} characters.`);
  const now = ctx.now();
  const a: Announcement = {
    id: newId(now),
    text,
    level: input.level,
    createdAt: new Date(now).toISOString(),
    expiresAt: input.expiresInHours ? new Date(now + input.expiresInHours * 3_600_000).toISOString() : null,
  };
  await putSetting(ctx.db, 'announcement', a);
  await writeAudit(ctx.db, { actorId: actor.id, action: 'announcement.set', targetType: 'settings', targetId: 'announcement', meta: { level: a.level, expires: a.expiresAt } }, new Date(now));
  ctx.rt.toEveryone('announcement.changed', {});
  return a;
}

export async function clearAnnouncement(ctx: AppContext, actor: User): Promise<void> {
  await putSetting(ctx.db, 'announcement', null);
  await writeAudit(ctx.db, { actorId: actor.id, action: 'announcement.clear', targetType: 'settings', targetId: 'announcement' }, new Date(ctx.now()));
  ctx.rt.toEveryone('announcement.changed', {});
}
