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
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const hasBody = method !== 'GET' && (method !== 'DELETE' || body !== undefined);
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: hasBody ? { 'content-type': 'application/json' } : undefined,
    body: hasBody ? JSON.stringify(body ?? {}) : undefined,
  });
  if (res.status === 204) return undefined as T;
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(res.status, e?.code ?? 'unknown', e?.message ?? res.statusText, e?.issues ?? []);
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
  status: 'active' | 'disabled';
  locale: string;
  totpEnabled: boolean;
  mustChangePassword: boolean;
  canCreateServers: boolean;
  /** the stored switch an admin toggles (admins always can create servers) */
  canCreateServersFlag: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface PublicConfig {
  version: string;
  needsSetup: boolean;
  registrationEnabled: boolean;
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
  createdAt: string;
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
}

export interface ServerDetail {
  server: ServerSummary;
  me: { permissions: string; isOwner: boolean; roleIds: string[]; highestPosition: number };
  roles: Role[];
  channels: Channel[];
  memberCount: number;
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

export interface Msg {
  id: string;
  channelId: string;
  author: { id: string; username: string; displayName: string };
  content: string;
  createdAt: string;
  editedAt: string | null;
  /** client-only state for optimistic sends */
  pending?: boolean;
  failed?: boolean;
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
