import { and, count, eq, isNull } from 'drizzle-orm';
import { fileTypeFromBuffer } from 'file-type';
import sharp from 'sharp';
import { Permission } from '@kenareham/shared';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { attachments, servers, type User } from '../db/schema';
import { HttpError, badRequest, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { errFields } from '../logging';
import { BlobStore, type BlobKind } from '../storage';
import { hit } from '../security/rate-limit';
import { requirePerm } from './access';
import { attachmentDto, attachmentName, type AttachmentDto } from './attachments';
import { getSetting } from './common';
import { requireTextChannel } from './messages';

export const DEFAULT_UPLOAD_MB = 25;
export const MAX_UPLOAD_MB = 100;
export const MAX_PENDING_UPLOADS = 10;

/** Image types we decode and re-encode (this strips EXIF, GPS and other embedded metadata). */
const REENCODE: Record<string, 'jpeg' | 'png' | 'webp'> = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
/** Types the browser may display inline. Everything else is always served as a download. */
const INLINE_IMAGES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export async function uploadLimitBytes(ctx: AppContext): Promise<number> {
  const mb = await getSetting<number>(ctx.db, 'upload_max_mb', DEFAULT_UPLOAD_MB);
  return Math.min(Math.max(mb, 1), MAX_UPLOAD_MB) * 1024 * 1024;
}

/** Scanning is required when the platform, the server or the user says so. */
export async function scanRequired(ctx: AppContext, user: Pick<User, 'forceScan'>, serverId: string | null): Promise<boolean> {
  if (user.forceScan) return true;
  if (await getSetting<boolean>(ctx.db, 'scan_uploads', false)) return true;
  if (!serverId) return false; // direct messages: only the platform setting and the per-user force apply
  const [s] = await ctx.db.select({ scan: servers.scanRequired }).from(servers).where(eq(servers.id, serverId));
  return !!s?.scan;
}

function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'file';
  // control characters and path separators out; keep unicode (Persian names are common)
  const v = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim().replace(/\s+/g, ' ').slice(0, 120);
  return v || 'file';
}

interface Processed {
  data: Buffer;
  mime: string;
  width: number | null;
  height: number | null;
  thumb: Buffer | null;
}

async function process(original: Buffer): Promise<Processed> {
  const sniffed = await fileTypeFromBuffer(original);
  const mime = sniffed?.mime ?? 'application/octet-stream';

  if (mime in REENCODE) {
    try {
      const pipeline = sharp(original, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate(); // rotate() bakes the EXIF orientation in
      const { data, info } = await (REENCODE[mime] === 'jpeg' ? pipeline.jpeg({ quality: 88 }) : REENCODE[mime] === 'png' ? pipeline.png() : pipeline.webp({ quality: 88 })).toBuffer({
        resolveWithObject: true,
      });
      const thumb = await sharp(data).resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
      return { data, mime, width: info.width, height: info.height, thumb };
    } catch {
      throw badRequest('invalid_image', 'That image could not be read.');
    }
  }
  if (mime === 'image/gif') {
    // kept byte-for-byte so animation survives; only the first frame is used for the thumbnail
    try {
      const meta = await sharp(original, { limitInputPixels: 40_000_000 }).metadata();
      const thumb = await sharp(original).resize(480, 480, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
      return { data: original, mime, width: meta.width ?? null, height: meta.pageHeight ?? meta.height ?? null, thumb };
    } catch {
      throw badRequest('invalid_image', 'That image could not be read.');
    }
  }
  return { data: original, mime, width: null, height: null, thumb: null };
}

export interface IncomingFile {
  filename: string;
  data: Buffer;
}

export async function storeUpload(
  ctx: AppContext,
  user: User,
  channelId: string,
  /** reads the request body; called only after every permission check passed, with the size limit to enforce */
  readFile: (limitBytes: number) => Promise<IncomingFile>,
): Promise<AttachmentDto> {
  const access = await requireTextChannel(ctx, user.id, channelId);
  requirePerm(access.perms, Permission.SendMessages);
  requirePerm(access.perms, Permission.AttachFiles);
  // the server would see the file: not offered in end-to-end encrypted conversations (ADR-084)
  if (access.channel.encryptionMode === 'e2ee') throw badRequest('e2ee_no_files', 'Files cannot be sent in end-to-end encrypted conversations yet.');
  await hit(ctx.kv, `upload:${user.id}`, 30, 600); // 30 uploads / 10 min

  const [{ n: pending }] = await ctx.db.select({ n: count() }).from(attachments).where(and(eq(attachments.uploaderId, user.id), isNull(attachments.messageId)));
  if (Number(pending) >= MAX_PENDING_UPLOADS) throw badRequest('too_many_pending', 'Send or remove your waiting files first.');

  const limit = await uploadLimitBytes(ctx);
  const file = await readFile(limit);
  if (file.data.length === 0) throw badRequest('empty_file', 'That file is empty.');
  if (file.data.length > limit) {
    ctx.logs.files.info('rejected', { user: user.id, why: 'file_too_large', size: file.data.length, limit });
    throw new HttpError(413, 'file_too_large', `Files are limited to ${Math.round(limit / 1024 / 1024)} MB.`);
  }

  const processed = await process(file.data).catch((err) => {
    ctx.logs.files.info('rejected', { user: user.id, why: (err as { code?: string }).code ?? 'unreadable', size: file.data.length });
    throw err;
  });

  // antivirus policy: platform setting, server flag or per-user force
  let scanned = false;
  if (await scanRequired(ctx, user, access.channel.serverId)) {
    if (!ctx.scanner) {
      ctx.logs.files.error('scanner_missing', { user: user.id, why: 'scanning is required but no scanner is configured (./kenareham.sh clamav on)' });
      throw new HttpError(503, 'scanner_unavailable', 'Virus scanning is required but the scanner is not available. Try again later.');
    }
    let result;
    try {
      result = await ctx.scanner.scan(processed.data);
    } catch (err) {
      ctx.logs.files.error('scanner_failed', { user: user.id, ...errFields(err) });
      throw new HttpError(503, 'scanner_unavailable', 'Virus scanning is required but the scanner is not available. Try again later.');
    }
    if (!result.clean) {
      ctx.logs.files.warn('malware_blocked', { user: user.id, signature: result.signature ?? 'unknown', size: processed.data.length });
      await writeAudit(ctx.db, { actorId: user.id, action: 'upload.blocked', targetType: access.channel.serverId ? 'server' : 'channel', targetId: access.channel.serverId ?? access.channel.id, meta: { signature: result.signature ?? 'unknown' } }, new Date(ctx.now()));
      throw new HttpError(422, 'malware_detected', 'This file was blocked because it contains malware.');
    }
    scanned = true;
  }

  const id = newId(ctx.now());
  const key = BlobStore.newKey();
  await ctx.blobs.put(id, 'file', key, processed.data);
  if (processed.thumb) await ctx.blobs.put(id, 'thumb', key, processed.thumb);
  try {
    const [row] = await ctx.db
      .insert(attachments)
      .values({
        id,
        channelId,
        uploaderId: user.id,
        nameEnc: ctx.keyring.seal(cleanFileName(file.filename), 'messages', `att:${id}`),
        mime: processed.mime,
        size: processed.data.length,
        width: processed.width,
        height: processed.height,
        hasThumb: !!processed.thumb,
        keyWrapped: ctx.keyring.seal(key.toString('base64'), 'key-wrap', `att-key:${id}`),
        scanned,
        createdAt: new Date(ctx.now()),
      })
      .returning();
    ctx.logs.files.info('stored', { user: user.id, attachment: id, mime: processed.mime, size: processed.data.length, scanned });
    return attachmentDto(ctx, row);
  } catch (e) {
    ctx.logs.files.error('store_failed', { user: user.id, attachment: id, ...errFields(e) });
    await ctx.blobs.remove(id).catch(() => {});
    throw e;
  }
}

export interface Download {
  data: Buffer;
  mime: string;
  name: string;
  inline: boolean;
}

/** Decrypt a file for a user who may currently read the channel it was posted in (or who uploaded it and has not sent it yet). */
export async function readAttachment(ctx: AppContext, userId: string, attachmentId: string, kind: BlobKind): Promise<Download> {
  const [row] = await ctx.db.select().from(attachments).where(eq(attachments.id, attachmentId));
  if (!row) throw notFound('attachment_not_found');
  if (row.messageId === null) {
    if (row.uploaderId !== userId) throw notFound('attachment_not_found');
  }
  const access = await requireTextChannel(ctx, userId, row.channelId).catch(() => {
    throw notFound('attachment_not_found');
  });
  requirePerm(access.perms, Permission.ReadHistory, 'attachment_forbidden');
  if (kind === 'thumb' && !row.hasThumb) throw notFound('attachment_not_found');

  const key = Buffer.from(ctx.keyring.openText(row.keyWrapped, 'key-wrap', `att-key:${row.id}`), 'base64');
  let data: Buffer;
  try {
    data = await ctx.blobs.get(row.id, kind, key);
  } catch (err) {
    ctx.logs.files.error('blob_unreadable', { attachment: row.id, kind, ...errFields(err) }); // missing file, wrong master key or damage
    throw notFound('attachment_not_found'); // blob missing or corrupt
  }
  const isImage = INLINE_IMAGES.has(row.mime);
  return {
    data,
    mime: kind === 'thumb' ? 'image/webp' : isImage ? row.mime : 'application/octet-stream',
    name: attachmentName(ctx, row),
    inline: isImage,
  };
}

/** The uploader removes an upload they have not sent yet. */
export async function discardUpload(ctx: AppContext, userId: string, attachmentId: string): Promise<void> {
  const res = await ctx.db
    .delete(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.uploaderId, userId), isNull(attachments.messageId)))
    .returning({ id: attachments.id });
  if (res.length === 0) throw notFound('attachment_not_found');
  await ctx.blobs.remove(attachmentId).catch(() => {});
}

