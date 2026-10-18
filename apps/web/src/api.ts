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
  replyTo: { id: string; author: string; snippet: string; deleted: boolean } | null;
  attachments: Attachment[];
  reactions: Reaction[];
  mentions: { userIds: string[]; everyone: boolean };
  thread: { id: string; name: string; replyCount: number; lastReplyAt: string | null } | null;
  /** client-only state for optimistic sends */
  pending?: boolean;
  failed?: boolean;
}

export interface SearchHit extends Msg {
  channelName: string;
}

export interface ReportItem {
  id: string;
  status: 'open' | 'dismissed' | 'actioned';
  reason: string;
  createdAt: string;
  /** null for reports about direct messages */
  serverId: string | null;
  serverName: string | null;
  kind: 'channel' | 'dm' | 'group_dm';
  channelName: string;
  reporter: { id: string; username: string; displayName: string };
  author: { id: string; username: string; displayName: string };
  messageExists: boolean;
  resolvedBy: { id: string; username: string; displayName: string } | null;
  resolvedAt: string | null;
  note: string;
}

export interface ReportDetail extends ReportItem {
  snapshot: { content: string; attachments: string[]; authorName: string; channelName: string; serverName: string; messageCreatedAt: string };
  otherReports: number;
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
