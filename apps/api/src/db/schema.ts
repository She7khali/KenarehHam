import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    usernameLower: text('username_lower').notNull().unique(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    /** platform role: owner (first admin) > admin > user */
    role: text('role').notNull().default('user'),
    /** active | disabled */
    status: text('status').notNull().default('active'),
    locale: text('locale').notNull().default('en'),
    /** TOTP secret sealed by Keyring (purpose key-wrap, AAD totp:<userId>) */
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    /** sha256 hashes of unused recovery codes */
    recoveryCodes: jsonb('recovery_codes').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    /** admins/owner can always create servers; members need this switched on by an admin */
    canCreateServers: boolean('can_create_servers').notNull().default(false),
    referralCodeId: text('referral_code_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastLoginAt: ts('last_login_at'),
    passwordChangedAt: ts('password_changed_at').notNull().defaultNow(),
  },
  (t) => [index('users_created_idx').on(t.id)],
);

export const referralCodes = pgTable('referral_codes', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  note: text('note').notNull().default(''),
  maxUses: integer('max_uses').notNull().default(1),
  uses: integer('uses').notNull().default(0),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const referralUses = pgTable('referral_uses', {
  id: text('id').primaryKey(),
  codeId: text('code_id')
    .notNull()
    .references(() => referralCodes.id),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  usedAt: ts('used_at').notNull().defaultNow(),
});

export const passwordResets = pgTable('password_resets', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  codeHash: text('code_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Append-only, hash-chained. See audit.ts. */
export const auditLog = pgTable(
  'audit_log',
  {
    seq: bigint('seq', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    id: text('id').notNull().unique(),
    at: ts('at').notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    prevHash: text('prev_hash').notNull(),
    hash: text('hash').notNull(),
  },
  (t) => [index('audit_action_idx').on(t.action), index('audit_actor_idx').on(t.actorId)],
);

export type User = typeof users.$inferSelect;
export type ReferralCode = typeof referralCodes.$inferSelect;
export type AuditRow = typeof auditLog.$inferSelect;

// ---------------------------------------------------------------------------
// Servers, membership, roles, channels
// ---------------------------------------------------------------------------

export const servers = pgTable('servers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** set by a platform admin; members cannot use a suspended server */
  suspendedAt: ts('suspended_at'),
});

export const serverMembers = pgTable(
  'server_members',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    nickname: text('nickname'),
    joinedAt: ts('joined_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.userId] }), index('server_members_user_idx').on(t.userId)],
);

export const roles = pgTable(
  'roles',
  {
    id: text('id').primaryKey(),
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color'),
    /** permission bitfield as a decimal string */
    permissions: text('permissions').notNull(),
    /** higher = more senior; @everyone is 0 */
    position: integer('position').notNull().default(1),
    isEveryone: boolean('is_everyone').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('roles_server_idx').on(t.serverId), uniqueIndex('roles_one_everyone').on(t.serverId).where(sql`${t.isEveryone}`)],
);

export const memberRoles = pgTable(
  'member_roles',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    roleId: text('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] }), index('member_roles_server_idx').on(t.serverId, t.userId)],
);

export const channels = pgTable(
  'channels',
  {
    id: text('id').primaryKey(),
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    /** text | voice | category */
    type: text('type').notNull(),
    name: text('name').notNull(),
    topic: text('topic').notNull().default(''),
    position: integer('position').notNull().default(0),
    parentId: text('parent_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('channels_server_idx').on(t.serverId)],
);

export const channelOverwrites = pgTable(
  'channel_overwrites',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    /** role | member */
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    allow: text('allow').notNull().default('0'),
    deny: text('deny').notNull().default('0'),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.targetType, t.targetId] })],
);

export const serverInvites = pgTable('server_invites', {
  id: text('id').primaryKey(),
  serverId: text('server_id')
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id),
  /** null = unlimited */
  maxUses: integer('max_uses'),
  uses: integer('uses').notNull().default(0),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const serverBans = pgTable(
  'server_bans',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    bannedBy: text('banned_by')
      .notNull()
      .references(() => users.id),
    reason: text('reason').notNull().default(''),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.serverId, t.userId] })],
);

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export const messages = pgTable(
  'messages',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    authorId: text('author_id')
      .notNull()
      .references(() => users.id),
    /** Keyring-sealed body (purpose "messages", AAD "msg:<id>"). Plaintext is never stored. */
    contentEnc: text('content_enc').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    editedAt: ts('edited_at'),
  },
  (t) => [index('messages_channel_idx').on(t.channelId, t.id)],
);

export const readStates = pgTable(
  'read_states',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    lastReadId: text('last_read_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.channelId] })],
);

export type Server = typeof servers.$inferSelect;
export type Role = typeof roles.$inferSelect;
export type Channel = typeof channels.$inferSelect;
export type Message = typeof messages.$inferSelect;
