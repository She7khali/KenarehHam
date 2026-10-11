import { Permission, permsToString } from '@kenareham/shared';
import type { Channel, Dm, Member, Person } from '../api';

/** What every participant of a direct message may do (mirrors DM_PERMISSIONS on the server; the server is authoritative). */
export const DM_PERMS = permsToString(Permission.ViewChannel | Permission.SendMessages | Permission.ReadHistory | Permission.AttachFiles | Permission.AddReactions);

const others = (dm: Dm, meId: string): Person[] => dm.participants.filter((p) => p.id !== meId);

/** "Alice" for a 1:1, the group's name, or the other people's names for an unnamed group. */
export function dmTitle(dm: Dm, meId: string): string {
  const rest = others(dm, meId);
  if (dm.type === 'dm') return rest[0]?.displayName ?? '…';
  if (dm.name) return dm.name;
  const names = rest.map((p) => p.displayName);
  return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} +${names.length - 3}`;
}

/** The conversation as a "channel", so the same chat components can show it. */
export function dmChannel(dm: Dm, meId: string): Channel {
  return {
    id: dm.id,
    serverId: '',
    type: 'text',
    name: dmTitle(dm, meId),
    topic: '',
    position: 0,
    parentId: null,
    permissions: DM_PERMS,
    lastMessageId: dm.lastMessageId,
    lastReadId: dm.lastReadId,
    mentionCount: 0,
  };
}

/** Participants in the shape the message list and the @mention autocomplete expect. */
export function dmMembers(dm: Dm): Member[] {
  return dm.participants.map((p) => ({ userId: p.id, username: p.username, displayName: p.displayName, nickname: null, joinedAt: dm.createdAt, roleIds: [], isOwner: p.id === dm.ownerId }));
}

export const totalUnread = (dms: Dm[]): number => dms.reduce((n, d) => n + d.unread, 0);

/** Sort key: most recent activity first. */
export const byActivity = (a: Dm, b: Dm): number => (b.lastMessageId ?? b.id).localeCompare(a.lastMessageId ?? a.id);
