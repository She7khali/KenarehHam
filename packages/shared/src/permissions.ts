/**
 * Discord-style permission bitfield. Bigint so we are not limited to 32 flags.
 * The same code runs on the server (authoritative) and in the client (UI hints only).
 */
export const Permission = {
  ViewChannel: 1n << 0n,
  SendMessages: 1n << 1n,
  ReadHistory: 1n << 2n,
  AttachFiles: 1n << 3n,
  AddReactions: 1n << 4n,
  MentionEveryone: 1n << 5n,
  CreateThreads: 1n << 6n,
  ManageMessages: 1n << 7n,
  Connect: 1n << 8n,
  Speak: 1n << 9n,
  Video: 1n << 10n,
  MuteMembers: 1n << 11n,
  ManageChannels: 1n << 12n,
  ManageRoles: 1n << 13n,
  ManageServer: 1n << 14n,
  CreateInvite: 1n << 15n,
  KickMembers: 1n << 16n,
  BanMembers: 1n << 17n,
  Administrator: 1n << 18n,
} as const;

export type PermissionName = keyof typeof Permission;

export const ALL_PERMISSIONS: bigint = Object.values(Permission).reduce((a, b) => a | b, 0n);

/** Permissions every member gets from the implicit @everyone role by default. */
export const DEFAULT_EVERYONE: bigint =
  Permission.ViewChannel |
  Permission.SendMessages |
  Permission.ReadHistory |
  Permission.AttachFiles |
  Permission.AddReactions |
  Permission.CreateThreads |
  Permission.Connect |
  Permission.Speak |
  Permission.Video;

export interface RoleInput {
  id: string;
  permissions: bigint;
}

export interface OverwriteInput {
  /** role id or user id */
  targetId: string;
  targetType: 'role' | 'member';
  allow: bigint;
  deny: bigint;
}

export interface ComputeInput {
  isOwner: boolean;
  /** The @everyone role of the server. */
  everyone: RoleInput;
  /** Roles the member holds (excluding @everyone). */
  memberRoles: RoleInput[];
  memberId: string;
  /** Overwrites for the channel being checked (may be empty for server-wide checks). */
  overwrites?: OverwriteInput[];
}

export function has(perms: bigint, flag: bigint): boolean {
  return (perms & flag) === flag;
}

/**
 * Compute effective permissions of a member, optionally within a channel.
 * Order (same as Discord): base roles -> @everyone overwrite -> role overwrites -> member overwrite.
 * Owner and Administrator bypass everything.
 */
export function computePermissions(input: ComputeInput): bigint {
  if (input.isOwner) return ALL_PERMISSIONS;

  let perms = input.everyone.permissions;
  for (const r of input.memberRoles) perms |= r.permissions;

  if (has(perms, Permission.Administrator)) return ALL_PERMISSIONS;

  const ow = input.overwrites ?? [];

  const everyoneOw = ow.find((o) => o.targetType === 'role' && o.targetId === input.everyone.id);
  if (everyoneOw) perms = (perms & ~everyoneOw.deny) | everyoneOw.allow;

  const roleIds = new Set(input.memberRoles.map((r) => r.id));
  let roleAllow = 0n;
  let roleDeny = 0n;
  for (const o of ow) {
    if (o.targetType === 'role' && roleIds.has(o.targetId)) {
      roleAllow |= o.allow;
      roleDeny |= o.deny;
    }
  }
  perms = (perms & ~roleDeny) | roleAllow;

  const memberOw = ow.find((o) => o.targetType === 'member' && o.targetId === input.memberId);
  if (memberOw) perms = (perms & ~memberOw.deny) | memberOw.allow;

  // Without ViewChannel nothing else in a channel is usable.
  if (ow.length > 0 && !has(perms, Permission.ViewChannel)) return 0n;

  return perms;
}

// ---------------------------------------------------------------------------
// Wire format + UI metadata
// ---------------------------------------------------------------------------

/** Permissions travel as decimal strings (JSON has no bigint). */
export function permsToString(p: bigint): string {
  return p.toString(10);
}

export function parsePerms(s: string): bigint {
  if (!/^\d{1,20}$/.test(s)) throw new Error('Invalid permission value');
  const v = BigInt(s);
  if ((v & ~ALL_PERMISSIONS) !== 0n) throw new Error('Unknown permission bits');
  return v;
}

export function permissionNames(p: bigint): PermissionName[] {
  return (Object.keys(Permission) as PermissionName[]).filter((k) => has(p, Permission[k]));
}

/** Grouping used by the role editor UI. */
export const PERMISSION_GROUPS: Array<{ id: string; perms: PermissionName[] }> = [
  { id: 'general', perms: ['ViewChannel', 'CreateInvite'] },
  { id: 'text', perms: ['SendMessages', 'ReadHistory', 'AttachFiles', 'AddReactions', 'MentionEveryone', 'CreateThreads', 'ManageMessages'] },
  { id: 'voice', perms: ['Connect', 'Speak', 'Video', 'MuteMembers'] },
  { id: 'admin', perms: ['ManageChannels', 'ManageRoles', 'ManageServer', 'KickMembers', 'BanMembers', 'Administrator'] },
];

/** Permissions that make sense as per-channel overwrites (no server-wide powers). */
export const CHANNEL_PERMS: PermissionName[] = [
  'ViewChannel', 'SendMessages', 'ReadHistory', 'AttachFiles', 'AddReactions', 'MentionEveryone', 'CreateThreads', 'ManageMessages', 'Connect', 'Speak', 'Video', 'MuteMembers',
];
