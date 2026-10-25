import { recordEvent, reportProblem } from './diagnostics';

export interface Issue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public issues: Issue[] = [],
    /** the reference the server wrote on every log line of this request (X-Request-Id); shown with unexpected errors */
    public requestId?: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const hasBody = method !== 'GET' && (method !== 'DELETE' || body !== undefined);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: hasBody ? { 'content-type': 'application/json' } : undefined,
      body: hasBody ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch (e) {
    // no answer at all: the network is down, or the server is
    void reportProblem('network', e, 'fetch', { method, route: url.split('?')[0] });
    throw e;
  }
  if (res.status === 204) return undefined as T;
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const e = data?.error;
    const requestId = e?.requestId ?? res.headers.get('x-request-id') ?? undefined;
    const route = url.split('?')[0];
    recordEvent('api', `${method} ${route} -> ${res.status} ${e?.code ?? ''}${requestId ? ` ref ${requestId}` : ''}`);
    // answers the app itself did not write (Caddy: 502/503/504) never reach the server's own log, so tell it
    if (res.status >= 502 && !e?.code) void reportProblem('api', new Error(`${res.status} ${res.statusText}`), 'proxy', { method, route, status: res.status });
    throw new ApiError(res.status, e?.code ?? 'unknown', e?.message ?? res.statusText, e?.issues ?? [], requestId);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T = void>(url: string, body?: unknown) => request<T>('POST', url, body),
  put: <T>(url: string, body?: unknown) => request<T>('PUT', url, body),
  patch: <T>(url: string, body?: unknown) => request<T>('PATCH', url, body),
  del: <T = void>(url: string, body?: unknown) => request<T>('DELETE', url, body),
};

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: 'owner' | 'admin' | 'user';
  status: 'active' | 'disabled' | 'deleted';
  locale: string;
  totpEnabled: boolean;
  mustChangePassword: boolean;
  canCreateServers: boolean;
  /** the stored switch an admin toggles (admins always can create servers) */
  canCreateServersFlag: boolean;
  forceScan: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface Brand {
  name: string;
  welcome: string;
  /** changes when the logo does; null when there is none */
  logoVersion: number | null;
}

export interface PublicConfig {
  version: string;
  needsSetup: boolean;
  registrationEnabled: boolean;
  brand: Brand;
}

export interface SessionInfo {
  sid: string;
  createdAt: number;
  lastSeenAt: number;
  ip: string;
  userAgent: string;
  current?: boolean;
}

export interface ReferralCode {
  id: string;
  code: string;
  note: string;
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | number | null;
}

// ---- servers & chat ----
export interface ServerSummary {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  suspended: boolean;
  retentionDays: number | null;
  scanRequired: boolean;
  createdAt: string;
  /** rail summary from /me/servers */
  unread?: boolean;
  mentions?: number;
}

export interface Role {
  id: string;
  name: string;
  color: string | null;
  permissions: string;
  position: number;
  isEveryone: boolean;
}

export interface Channel {
  id: string;
  serverId: string;
  type: 'text' | 'voice' | 'category';
  name: string;
  topic: string;
  position: number;
  parentId: string | null;
  permissions: string;
  lastMessageId: string | null;
  lastReadId: string | null;
  mentionCount: number;
}

export interface ServerDetail {
  server: ServerSummary;
  me: { permissions: string; isOwner: boolean; roleIds: string[]; highestPosition: number };
  roles: Role[];
  channels: Channel[];
  memberCount: number;
  platformRetentionMaxDays: number | null;
}

export interface Member {
  userId: string;
  username: string;
  displayName: string;
  nickname: string | null;
  joinedAt: string;
  roleIds: string[];
  isOwner: boolean;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  hasThumb: boolean;
}

export interface Reaction {
  emoji: string;
  count: number;
  me: boolean;
}

export interface Msg {
  id: string;
  channelId: string;
  threadId: string | null;
  author: { id: string; username: string; displayName: string };
  content: string;
  createdAt: string;
  editedAt: string | null;
  /** `e2ee`: the quoted message is end-to-end encrypted, the app fills in the snippet itself */
  replyTo: { id: string; author: string; snippet: string; deleted: boolean; e2ee?: boolean } | null;
  attachments: Attachment[];
  reactions: Reaction[];
  mentions: { userIds: string[]; everyone: boolean };
  thread: { id: string; name: string; replyCount: number; lastReplyAt: string | null } | null;
  /** end-to-end encrypted: `content` is empty, the text is in the ciphertext */
  e2ee?: { epoch: number; ciphertext: string };
  /** pinned to the channel: since when */
  pinnedAt?: string | null;
  /** a poll: `content` is the question; votes are counted anonymously, `myVotes` is only mine (empty in broadcasts) */
  poll?: { options: Array<{ text: string; votes: number }>; multi: boolean; closesAt: string | null; closed: boolean; voters: number; myVotes: number[] };
  /** client-only state for optimistic sends */
  pending?: boolean;
  failed?: boolean;
  /** client-only: an encrypted message whose text is not shown (being opened, cannot be opened here, keys locked) */
  sealed?: 'pending' | 'failed' | 'locked';
}

export interface SearchHit extends Msg {
  channelName: string;
}

export type { ReportCategory, ReportTarget } from '@kenareham/shared';
import type { ReportCategory, ReportTarget } from '@kenareham/shared';

export type ReportStatus = 'open' | 'dismissed' | 'actioned' | 'withdrawn';
export type ReportAction = 'dismiss' | 'delete_message' | 'suspend_author' | 'delete_and_suspend' | 'suspend_server';
export interface ReportPerson {
  id: string;
  username: string;
  displayName: string;
  status: string;
}

export interface ReportItem {
  id: string;
  /** what is reported: a message, a person or a server */
  target: ReportTarget;
  category: ReportCategory;
  status: ReportStatus;
  reason: string;
  createdAt: string;
  /** message: its server (null in a direct message); person: the server it came from; server: the reported server */
  serverId: string | null;
  serverName: string | null;
  serverSuspended: boolean;
  /** message reports: where the message was */
  kind: 'channel' | 'dm' | 'group_dm' | null;
  channelName: string | null;
  reporter: ReportPerson;
  /** the person the report is about (for a server report: its owner) */
  author: ReportPerson;
  messageExists: boolean;
  resolvedBy: ReportPerson | null;
  resolvedAt: string | null;
  note: string;
}

export interface MessageSnapshot {
  content: string;
  /** end-to-end encrypted message: the text came from the reporter's app; the server could not read or check it */
  supplied?: boolean;
  attachments: string[];
  authorName: string;
  channelName: string;
  serverName: string;
  messageCreatedAt: string;
}
export interface UserSnapshot {
  displayName: string;
  username: string;
  accountCreatedAt: string;
  serverName: string;
}
export interface ServerSnapshot {
  serverName: string;
  ownerName: string;
  members: number;
  serverCreatedAt: string;
}

export interface ReportDetail extends ReportItem {
  snapshot: MessageSnapshot | UserSnapshot | ServerSnapshot;
  otherReports: number;
  /** how often this person was reported (platform administrators only) */
  history: { total: number; open: number; actioned: number } | null;
  /** what may be done about this report */
  actions: ReportAction[];
}

/** One of my own reports, as I see it in Account, My reports. */
export interface MyReport {
  id: string;
  target: ReportTarget;
  category: ReportCategory;
  reason: string;
  status: ReportStatus;
  createdAt: string;
  resolvedAt: string | null;
  person: string | null;
  username: string | null;
  serverName: string | null;
  place: 'channel' | 'dm' | 'group_dm' | null;
  channelName: string | null;
}

export interface StatsDay {
  day: string;
  messages: number;
  activePeople: number;
  newAccounts: number;
  newServers: number;
  reports: number;
  accounts: number | null;
  peakOnline: number | null;
  peakVoice: number | null;
  dbBytes: number | null;
  fileBytes: number | null;
}
export interface PeriodTotals {
  messages: number;
  activePeople: number;
  newAccounts: number;
  newServers: number;
  reports: number;
}
export interface StatsReport {
  range: 7 | 30 | 90 | 365;
  from: string;
  to: string;
  retentionDays: number | null;
  days: StatsDay[];
  totals: PeriodTotals & { reportsActioned: number };
  previous: PeriodTotals;
  now: { accounts: number; servers: number; onlineNow: number; files: number; fileBytes: number; dbBytes: number | null };
  topServers: Array<{ id: string; name: string; messages: number; activePeople: number }>;
  directMessages: { messages: number; activePeople: number };
}

export interface Invite {
  id: string;
  code: string;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
}

/** Upload one file (multipart). It stays private to the uploader until it is attached to a sent message. */
export async function uploadFile(channelId: string, file: File): Promise<Attachment> {
  const body = new FormData();
  body.append('file', file, file.name);
  const res = await fetch(`/api/channels/${channelId}/attachments`, { method: 'POST', credentials: 'same-origin', body });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'unknown', data?.error?.message ?? res.statusText, data?.error?.issues ?? []);
  return data as Attachment;
}

export const formatBytes = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

// ---- direct messages ----
export interface Person {
  id: string;
  username: string;
  displayName: string;
}

export interface Dm {
  id: string;
  type: 'dm' | 'group_dm';
  name: string | null;
  encryptionMode: 'server' | 'e2ee';
  ownerId: string | null;
  participants: Person[];
  lastMessageId: string | null;
  lastReadId: string | null;
  /** messages from other people you have not read (capped at 99) */
  unread: number;
  createdAt: string;
}

export const MAX_GROUP_MEMBERS = 10;

// ---- friends ----
export type Relation = 'none' | 'friends' | 'pending_out' | 'pending_in';

export interface PersonWithRelation extends Person {
  relation: Relation;
}

export interface FriendsData {
  friends: Person[];
  /** people who asked you */
  incoming: Person[];
  /** people you asked */
  outgoing: Person[];
  /** when true, new conversations need a friendship (platform setting) */
  dmRequiresFriends: boolean;
}
