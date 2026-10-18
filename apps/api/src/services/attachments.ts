import { and, eq, inArray, isNull } from 'drizzle-orm';
import { errFields } from '../logging';
import type { AppContext } from '../context';
import type { Db } from '../db/client';
import { attachments, type Attachment } from '../db/schema';
import { badRequest } from '../lib/errors';

export interface AttachmentDto {
  id: string;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  hasThumb: boolean;
}

export function attachmentName(ctx: AppContext, a: Pick<Attachment, 'id' | 'nameEnc'>): string {
  try {
    return ctx.keyring.openText(a.nameEnc, 'messages', `att:${a.id}`);
  } catch {
    return 'file';
  }
}

export const attachmentDto = (ctx: AppContext, a: Attachment): AttachmentDto => ({
  id: a.id,
  name: attachmentName(ctx, a),
  mime: a.mime,
  size: a.size,
  width: a.width,
  height: a.height,
  hasThumb: a.hasThumb,
});

export async function attachmentsByMessage(ctx: AppContext, messageIds: string[]): Promise<Map<string, AttachmentDto[]>> {
  const out = new Map<string, AttachmentDto[]>();
  if (messageIds.length === 0) return out;
  const rows = await ctx.db.select().from(attachments).where(inArray(attachments.messageId, messageIds)).orderBy(attachments.id);
  for (const r of rows) out.set(r.messageId!, [...(out.get(r.messageId!) ?? []), attachmentDto(ctx, r)]);
  return out;
}

/**
 * Attach previously uploaded files to a message. Every id must be an unattached upload of this user in this
 * channel; anything else aborts the whole send (so one bad id never silently drops a file).
 */
export async function claimAttachments(db: Db, userId: string, channelId: string, ids: string[], messageId: string): Promise<void> {
  if (ids.length === 0) return;
  const claimed = await db
    .update(attachments)
    .set({ messageId })
    .where(and(inArray(attachments.id, ids), eq(attachments.uploaderId, userId), eq(attachments.channelId, channelId), isNull(attachments.messageId)))
    .returning({ id: attachments.id });
  if (claimed.length !== ids.length) throw badRequest('invalid_attachment', 'One of the attached files is not available any more. Upload it again.');
}

/** Attachment ids (= blob ids) belonging to these messages. */
export async function attachmentIdsOf(ctx: AppContext, messageIds: string[]): Promise<string[]> {
  if (messageIds.length === 0) return [];
  const rows = await ctx.db.select({ id: attachments.id }).from(attachments).where(inArray(attachments.messageId, messageIds));
  return rows.map((r) => r.id);
}

/** Delete encrypted files from disk. Failures are ignored here: the orphan sweeper removes leftovers later. */
export async function removeBlobs(ctx: AppContext, ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => ctx.blobs.remove(id).catch((err) => ctx.logs.files.warn('remove_failed', { attachment: id, ...errFields(err) }))));
}

/** Plain file names of a message's attachments (for report snapshots). */
export async function attachmentNames(ctx: AppContext, messageId: string): Promise<string[]> {
  const rows = await ctx.db.select().from(attachments).where(eq(attachments.messageId, messageId)).orderBy(attachments.id);
  return rows.map((r) => attachmentName(ctx, r));
}
