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
    /** which push notifications this person wants: dm, mention, call, friend (a missing key means on) */
    notifyPrefs: jsonb('notify_prefs').$type<Record<string, boolean>>().notNull().default(sql`'{}'::jsonb`),
    /** admins/owner can always create servers; members need this switched on by an admin */
    canCreateServers: boolean('can_create_servers').notNull().default(false),
    /** owner can force every upload of this user through the antivirus scanner */
    forceScan: boolean('force_scan').notNull().default(false),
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
  /** messages older than this many days are purged (null = keep; the platform maximum may be lower) */
  retentionDays: integer('retention_days'),
  /** uploads in this server must pass the antivirus scanner */
  scanRequired: boolean('scan_required').notNull().default(false),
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
    /** null for direct messages and group DMs (they belong to no server) */
    serverId: text('server_id').references(() => servers.id, { onDelete: 'cascade' }),
    /** text | voice | category | dm | group_dm */
    type: text('type').notNull(),
    /** channel name; for group DMs it is sealed (purpose messages, AAD dmname:<id>) or '' */
    name: text('name').notNull(),
    /** DMs only: 'server' (sealed with the server key, ADR-006) or 'e2ee' (end-to-end, the server never has the key; ADR-030, ADR-084) */
    encryptionMode: text('encryption_mode').notNull().default('server'),
    /** e2ee conversations: the current key generation (a new one after every change of people or of someone's key) */
    e2eeEpoch: integer('e2ee_epoch').notNull().default(0),
    /** e2ee conversations: the people or someone's key changed; the next sender must make a new key first */
    e2eeRotate: boolean('e2ee_rotate').notNull().default(false),
    /** group DMs only: the member who manages the participant list */
    ownerId: text('owner_id'),
    /** 1:1 DMs only: sorted "<idA>:<idB>"; unique, so a pair of people has at most one conversation */
    pairKey: text('pair_key').unique(),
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
    /** the message this one replies to (same channel); not a FK so deleting the target keeps the reply */
    replyToId: text('reply_to_id'),
    /** set for messages that live inside a thread (they are not part of the main channel timeline) */
    threadId: text('thread_id'),
    mentionEveryone: boolean('mention_everyone').notNull().default(false),
    /** end-to-end encrypted messages: the key generation used; `content_enc` then holds the sender's ciphertext ("iv.ciphertext") */
    e2eeEpoch: integer('e2ee_epoch'),
    /** pinned to the channel (shown in its pins list) */
    pinnedAt: ts('pinned_at'),
    pinnedBy: text('pinned_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('messages_channel_idx').on(t.channelId, t.id),
    index('messages_thread_idx').on(t.threadId, t.id),
    index('messages_pinned_idx').on(t.channelId, t.pinnedAt).where(sql`${t.pinnedAt} is not null`),
  ],
);

/** A poll: the message's text is the question; the answers are sealed like message text (AAD "poll:<message id>"). */
export const polls = pgTable('polls', {
  messageId: text('message_id')
    .primaryKey()
    .references(() => messages.id, { onDelete: 'cascade' }),
  /** sealed JSON array of the answers */
  optionsEnc: text('options_enc').notNull(),
  /** people may pick more than one answer */
  multi: boolean('multi').notNull().default(false),
  /** voting ends by itself at this time (null: open until closed) */
  closesAt: ts('closes_at'),
  /** closed early by the author or a moderator */
  closedAt: ts('closed_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Who chose which answer. Only counts are ever shown (votes are anonymous to everybody, administrators included). */
export const pollVotes = pgTable(
  'poll_votes',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => polls.messageId, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    option: integer('option').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.option] })],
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

// ---------------------------------------------------------------------------
// Rich chat (M3)
// ---------------------------------------------------------------------------

export const messageReactions = pgTable(
  'message_reactions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    emoji: text('emoji').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
);

/** Plaintext on purpose: who was mentioned is needed for notifications. The text itself stays encrypted. */
export const messageMentions = pgTable(
  'message_mentions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index('message_mentions_user_idx').on(t.userId, t.messageId)],
);

export const threads = pgTable(
  'threads',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    parentMessageId: text('parent_message_id')
      .notNull()
      .unique()
      .references(() => messages.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('threads_channel_idx').on(t.channelId)],
);

export const attachments = pgTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    /** null until the upload is attached to a sent message (unattached uploads are garbage-collected) */
    messageId: text('message_id').references(() => messages.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    uploaderId: text('uploader_id')
      .notNull()
      .references(() => users.id),
    /** file name sealed with Keyring (purpose messages, AAD att:<id>) */
    nameEnc: text('name_enc').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    width: integer('width'),
    height: integer('height'),
    hasThumb: boolean('has_thumb').notNull().default(false),
    /** per-file AES key, wrapped by Keyring (purpose key-wrap, AAD att-key:<id>) */
    keyWrapped: text('key_wrapped').notNull(),
    scanned: boolean('scanned').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('attachments_message_idx').on(t.messageId), index('attachments_pending_idx').on(t.uploaderId, t.messageId)],
);

/** Blind index: HMAC(word, channel) per message. Whole-word AND search without storing searchable plaintext. */
export const searchTokens = pgTable(
  'search_tokens',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.token, t.messageId] })],
);

/** A member's report. Holds a sealed snapshot of that one message so admins can review it even if it is edited or deleted. */
export const reports = pgTable(
  'reports',
  {
    id: text('id').primaryKey(),
    /** what is reported: message | user | server */
    targetType: text('target_type').notNull().default('message'),
    /** spam | harassment | hate | sexual | violence | impersonation | illegal | other */
    category: text('category').notNull().default('other'),
    /** message: the message's server (null in a direct message); user: the server it was reported from (optional); server: the reported server */
    serverId: text('server_id'),
    /** message reports only */
    channelId: text('channel_id'),
    /** message reports only */
    messageId: text('message_id'),
    reporterId: text('reporter_id')
      .notNull()
      .references(() => users.id),
    /** the person the report is about: the message's author, the reported person, or the reported server's owner */
    authorId: text('author_id')
      .notNull()
      .references(() => users.id),
    reason: text('reason').notNull().default(''),
    /** sealed JSON snapshot of what was reported at that moment (purpose messages, AAD report:<id>) */
    snapshotEnc: text('snapshot_enc').notNull(),
    /** open | dismissed | actioned | withdrawn (by the person who reported) */
    status: text('status').notNull().default('open'),
    resolvedBy: text('resolved_by'),
    resolvedAt: ts('resolved_at'),
    note: text('note').notNull().default(''),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('reports_status_idx').on(t.status, t.id),
    uniqueIndex('reports_one_per_reporter').on(t.messageId, t.reporterId),
    // one open report per reporter and reported person / server (a new one is possible once the first was handled)
    uniqueIndex('reports_one_open_user').on(t.reporterId, t.authorId).where(sql`${t.targetType} = 'user' and ${t.status} = 'open'`),
    uniqueIndex('reports_one_open_server').on(t.reporterId, t.serverId).where(sql`${t.targetType} = 'server' and ${t.status} = 'open'`),
    index('reports_author_idx').on(t.authorId, t.id),
    index('reports_reporter_idx').on(t.reporterId, t.id),
  ],
);

/**
 * One row per day (UTC) of figures that cannot be recomputed later: sizes and peaks. Counts that can be derived from
 * the data itself (messages, new accounts, reports) are not stored here. Counts and sizes only, never names or text.
 */
export const statDays = pgTable('stat_days', {
  /** YYYY-MM-DD (UTC) */
  day: text('day').primaryKey(),
  accounts: integer('accounts').notNull().default(0),
  servers: integer('servers').notNull().default(0),
  dbBytes: bigint('db_bytes', { mode: 'number' }),
  fileBytes: bigint('file_bytes', { mode: 'number' }).notNull().default(0),
  files: integer('files').notNull().default(0),
  /** the most people online at one sampled moment that day */
  peakOnline: integer('peak_online').notNull().default(0),
  /** the most people in voice rooms and calls at one sampled moment that day */
  peakVoice: integer('peak_voice').notNull().default(0),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export type Attachment = typeof attachments.$inferSelect;
export type Report = typeof reports.$inferSelect;
export type Thread = typeof threads.$inferSelect;

// ---------------------------------------------------------------------------
// Direct messages (M4)
// ---------------------------------------------------------------------------

export const dmParticipants = pgTable(
  'dm_participants',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    /** the person closed this conversation; a new message brings it back */
    hiddenAt: ts('hidden_at'),
    addedBy: text('added_by'),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] }), index('dm_participants_user_idx').on(t.userId)],
);

/** blocker no longer receives (or can start) direct messages with blocked */
export const userBlocks = pgTable(
  'user_blocks',
  {
    blockerId: text('blocker_id')
      .notNull()
      .references(() => users.id),
    blockedId: text('blocked_id')
      .notNull()
      .references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), index('user_blocks_blocked_idx').on(t.blockedId)],
);

/**
 * Friend requests and friendships. One row per pair, ids sorted (low < high) so a pair can only exist once.
 * 'pending' rows were requested by requestedBy; 'accepted' rows are friendships.
 */
export const friendships = pgTable(
  'friendships',
  {
    lowId: text('low_id')
      .notNull()
      .references(() => users.id),
    highId: text('high_id')
      .notNull()
      .references(() => users.id),
    requestedBy: text('requested_by').notNull(),
    /** pending | accepted */
    status: text('status').notNull().default('pending'),
    createdAt: ts('created_at').notNull().defaultNow(),
    acceptedAt: ts('accepted_at'),
  },
  (t) => [primaryKey({ columns: [t.lowId, t.highId] }), index('friendships_high_idx').on(t.highId)],
);

/**
 * One row per browser/device that agreed to push notifications. The endpoint URL is a capability (whoever has it can
 * push to that browser), so it is stored sealed together with the encryption keys, and only a keyed hash is searchable.
 * Rows die with their login session (see services/push.ts).
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** the login session that registered it; the subscription ends with that session */
    sessionId: text('session_id').notNull(),
    endpointHash: text('endpoint_hash').notNull().unique(),
    /** sealed JSON: { endpoint, p256dh, auth } (purpose key-wrap, AAD push:<id>) */
    dataEnc: text('data_enc').notNull(),
    lang: text('lang').notNull().default('en'),
    failures: integer('failures').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSentAt: ts('last_sent_at'),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId), index('push_subscriptions_session_idx').on(t.sessionId)],
);

export type DmParticipant = typeof dmParticipants.$inferSelect;

/**
 * End-to-end encryption (ADR-084): one key pair per person (ECDH P-256), made in the browser. The server keeps the public
 * half and a backup of the private half that is locked with the person's recovery key (it cannot open it).
 */
export const e2eeIdentities = pgTable('e2ee_identities', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** base64 of the raw P-256 public key (65 bytes) */
  publicKey: text('public_key').notNull(),
  /** goes up when the person resets their keys (others are warned that the key changed) */
  keyVersion: integer('key_version').notNull().default(1),
  /** {v, kdf, iterations, salt, iv, ciphertext}: the private key, encrypted in the browser with the recovery key */
  backup: jsonb('backup').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** The conversation key of each generation, wrapped (encrypted) for each person in the conversation by one of them. */
export const e2eeChannelKeys = pgTable(
  'e2ee_channel_keys',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    epoch: integer('epoch').notNull(),
    recipientId: text('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    recipientKeyVersion: integer('recipient_key_version').notNull(),
    /** "iv.ciphertext" (base64): the conversation key, encrypted with a key both sides derive (ECDH + HKDF) */
    wrapped: text('wrapped').notNull(),
    wrapperId: text('wrapper_id').notNull(),
    /** the public key the wrapper used (kept, so the key stays readable after the wrapper resets theirs) */
    wrapperPublicKey: text('wrapper_public_key').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.epoch, t.recipientId] }), index('e2ee_keys_recipient_idx').on(t.recipientId)],
);

