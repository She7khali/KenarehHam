import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../app';
import { createRuntime, type Runtime } from '../bootstrap';
import { loadConfig } from '../config';
import { MemoryKV } from '../kv';
import { createLogs, type Category, type Level } from '../logging';
import { FakePushSender, FakeVoiceAdmin } from './fakes';
import { initSetupToken } from '../services/setup';
import { users } from '../db/schema';
import { eq } from 'drizzle-orm';

export interface TestApp {
  app: FastifyInstance;
  rt: Runtime;
  kv: MemoryKV;
  /** where this app instance stores encrypted uploads */
  uploadDir: string;
  /** every log line written during the test, in order */
  lines: LogLine[];
  /** stands in for LiveKit's RoomService */
  voiceAdmin: FakeVoiceAdmin;
  /** records push messages instead of sending them */
  pushSender: FakePushSender;
  /** move the KV clock forward (heartbeat expiry) */
  advanceKv(ms: number): void;
  /** wipe all data between tests */
  reset(): Promise<void>;
  close(): Promise<void>;
}

export interface LogLine {
  category: Category;
  level: Level;
  line: string;
}

export const PASSWORD = 'correct-horse-battery';
export const ORIGIN = 'http://localhost:5173';

export async function makeTestApp(): Promise<TestApp> {
  const uploadDir = mkdtempSync(join(tmpdir(), 'kn-uploads-'));
  const config = loadConfig({
    UPLOAD_DIR: uploadDir,
    LIVEKIT_API_KEY: 'testkey',
    LIVEKIT_API_SECRET: 'testsecret-testsecret-testsecret-1234',
    LIVEKIT_URL: 'wss://chat.test',
    NODE_ENV: 'test',
    PUBLIC_ORIGIN: ORIGIN,
    ARGON_MEMORY_KIB: '1024', // cheap hashing for tests only
    ARGON_TIME_COST: '1',
  });
  const clock = { offset: 0 };
  const kv = new MemoryKV(() => Date.now() + clock.offset);
  const lines: LogLine[] = [];
  const logs = createLogs({ level: 'debug', stdout: false, tap: (e) => lines.push(e) });
  const rt = await createRuntime(config, { kv, logs });
  const voiceAdmin = new FakeVoiceAdmin();
  rt.ctx.voiceAdmin = voiceAdmin;
  const pushSender = new FakePushSender();
  rt.ctx.pushSender = pushSender;
  const app = await buildApp(rt.ctx);
  await app.ready();
  return {
    app,
    rt,
    kv,
    uploadDir,
    lines,
    voiceAdmin,
    pushSender,
    advanceKv(ms: number) {
      clock.offset += ms;
    },
    async reset() {
      await rt.ctx.db.execute(
        sql`truncate table stat_days, reports, search_tokens, attachments, message_reactions, message_mentions, threads, messages, read_states, channel_overwrites, member_roles, channels, roles, server_bans, server_invites, server_members, servers, audit_log, password_resets, referral_uses, referral_codes, settings, users restart identity cascade`,
      );
      kv.flush();
      lines.length = 0;
      clock.offset = 0;
      voiceAdmin.reset();
      pushSender.reset();
      rt.ctx.now = Date.now;
      rt.ctx.setup.token = null;
      rt.ctx.scanner = null;
      rmSync(uploadDir, { recursive: true, force: true });
    },
    async close() {
      await app.close();
      await rt.close();
      rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

export function cookieOf(res: LightMyRequestResponse): string | undefined {
  const c = res.cookies.find((x) => x.name === 'kn_session');
  return c && c.value ? `kn_session=${c.value}` : undefined;
}

export function json<T = any>(res: LightMyRequestResponse): T {
  return res.json() as T;
}

export class Client {
  constructor(
    private t: TestApp,
    public cookie?: string,
    public ip = '10.0.0.1',
  ) {}

  async req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.t.app.inject({
      method,
      url,
      remoteAddress: this.ip,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      payload: body as never,
    });
    const c = cookieOf(res);
    if (c) this.cookie = c;
    return res;
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body?: unknown, headers?: Record<string, string>) => this.req('POST', url, body ?? {}, headers);
  put = (url: string, body?: unknown) => this.req('PUT', url, body);
  del = (url: string) => this.req('DELETE', url);
}

/** Create the owner through the real setup flow and return a logged-in client. */
export async function setupOwner(t: TestApp, username = 'owner', ip = '10.0.0.1'): Promise<Client> {
  const token = await initSetupToken(t.rt.ctx);
  const c = new Client(t, undefined, ip);
  const res = await c.post('/api/setup', { token, username, displayName: 'The Owner', password: PASSWORD });
  if (res.statusCode !== 201) throw new Error(`setup failed: ${res.body}`);
  return c;
}

export async function createCode(admin: Client, opts: Record<string, unknown> = {}): Promise<{ id: string; code: string }> {
  const res = await admin.post('/api/admin/referrals', { count: 1, maxUses: 1, expiresInDays: 7, ...opts });
  if (res.statusCode !== 201) throw new Error(`createCode failed: ${res.body}`);
  return json(res).items[0];
}

export async function registerUser(t: TestApp, admin: Client, username: string, ip = '10.0.1.1'): Promise<Client> {
  const { code } = await createCode(admin);
  const c = new Client(t, undefined, ip);
  const res = await c.post('/api/auth/register', { username, displayName: username, password: PASSWORD, referralCode: code });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.body}`);
  return c;
}

export async function promote(t: TestApp, username: string, role: 'admin' | 'user' | 'owner') {
  await t.rt.ctx.db.update(users).set({ role }).where(eq(users.usernameLower, username.toLowerCase()));
}

export const meId = async (c: Client): Promise<string> => json(await c.get('/api/auth/me')).user.id;

/** Make two people friends through the real request + accept flow. */
export async function befriend(a: Client, aId: string, b: Client, bId: string): Promise<void> {
  const req = await a.post('/api/friends/requests', { userId: bId });
  if (req.statusCode !== 201) throw new Error(`friend request failed: ${req.body}`);
  if (json(req).status === 'friends') return;
  const acc = await b.post(`/api/friends/requests/${aId}/accept`);
  if (acc.statusCode !== 204) throw new Error(`accept failed: ${acc.body}`);
}

/** A small world: platform owner, a server owned by "alice" (allowed to create servers), members bob and carol. */
export interface World {
  admin: Client;
  alice: Client;
  bob: Client;
  carol: Client;
  ids: { alice: string; bob: string; carol: string };
  serverId: string;
  generalId: string;
  everyoneId: string;
}

export async function makeWorld(t: TestApp): Promise<World> {
  const admin = await setupOwner(t);
  const alice = await registerUser(t, admin, 'alice', '10.1.0.1');
  const bob = await registerUser(t, admin, 'bob', '10.1.0.2');
  const carol = await registerUser(t, admin, 'carol', '10.1.0.3');
  const ids = { alice: await meId(alice), bob: await meId(bob), carol: await meId(carol) };
  const en = await admin.post(`/api/admin/users/${ids.alice}/can-create-servers`, { value: true });
  if (en.statusCode !== 204) throw new Error(`enable failed ${en.body}`);
  const created = await alice.post('/api/servers', { name: 'Gold Hall' });
  if (created.statusCode !== 201) throw new Error(`create server failed ${created.body}`);
  const detail = json(created);
  const serverId = detail.server.id as string;
  const invite = json(await alice.post(`/api/servers/${serverId}/invites`, {})).code as string;
  for (const c of [bob, carol]) {
    const j = await c.post(`/api/invites/${invite}/join`);
    if (j.statusCode !== 200) throw new Error(`join failed ${j.body}`);
  }
  return {
    admin,
    alice,
    bob,
    carol,
    ids,
    serverId,
    generalId: detail.channels.find((c: any) => c.type === 'text').id,
    everyoneId: detail.roles.find((r: any) => r.isEveryone).id,
  };
}
