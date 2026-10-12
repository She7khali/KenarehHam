#!/usr/bin/env node
// Load test for a running Kenareham: many people chatting at once over real HTTP and WebSocket connections.
//
//   node scripts/loadtest.mjs --url https://chat.example.com --admin owner:PASSWORD --users 200 --duration 60
//
// It signs in as an administrator, creates test accounts (named lt<random>_<n>) with one referral code, puts them into
// test servers, connects every account over WebSocket, and lets each send messages at a steady rate while all of them
// receive. It reports how many messages were sent and delivered, how long delivery took (p50/p95/p99), failed requests,
// and dropped connections. Afterwards it deletes the test accounts (and their messages) and the test servers.
//
// Needs: Node 20+, and `pnpm install` run once in this repository (it uses socket.io-client from there).
// A single machine looks like ONE address to the server, so the per-address request limit (600 a minute) would stop it:
// for the test set GLOBAL_RATE_PER_MIN=100000 in .env, `docker compose up -d api`, and put it back afterwards.
// With the internal certificate of LAN mode, run with NODE_EXTRA_CA_CERTS=kenareham-root-ca.crt (./kenareham.sh ca).
//
// Options (or environment variables LT_URL, LT_ADMIN):
//   --url URL          address of the server (required)
//   --admin USER:PASS  an administrator account (required)
//   --users N          test accounts (default 100)
//   --duration S       seconds of chatting (default 60)
//   --rate R           messages per person per second (default 0.1; the server allows at most 1)
//   --channels C       text channels per test server; people spread over them (default 3)
//   --keep             do not clean up afterwards
//   --max-p95 MS       fail (exit 1) if the 95th percentile delivery time is above this (default 1500)
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { io } = createRequire(join(root, 'apps/api/package.json'))('socket.io-client');

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const flag = (name) => argv.includes(`--${name}`);
if (flag('help') || flag('h')) {
  console.log(readUsage());
  process.exit(0);
}
function readUsage() {
  return 'Usage: node scripts/loadtest.mjs --url https://host --admin user:password [--users 100] [--duration 60] [--rate 0.1] [--channels 3] [--keep] [--max-p95 1500]';
}
const URL_ = (opt('url', process.env.LT_URL) ?? '').replace(/\/+$/, '');
const [adminUser, ...adminPassParts] = (opt('admin', process.env.LT_ADMIN) ?? '').split(':');
const adminPass = adminPassParts.join(':');
const USERS = Number(opt('users', 100));
const DURATION = Number(opt('duration', 60));
const RATE = Math.min(1, Number(opt('rate', 0.1)));
const CHANNELS = Math.max(1, Number(opt('channels', 3)));
const MAX_P95 = Number(opt('max-p95', 1500));
if (!URL_ || !adminUser || !adminPass) {
  console.error(readUsage());
  process.exit(2);
}
const PER_SERVER = 400; // a server holds 500 members at most
const SERVERS = Math.ceil(USERS / PER_SERVER);

// ---------------------------------------------------------------- tiny HTTP client with its own cookie
const stats = { http: new Map(), httpLatency: [] };
class Session {
  cookie = '';
  async call(method, path, body) {
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(URL_ + path, { method, headers: { 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}) }, body: body ? JSON.stringify(body) : method === 'GET' ? undefined : '{}' });
    } catch (e) {
      bump(stats.http, `network:${e.cause?.code ?? e.message}`);
      return { status: 0, json: null };
    }
    stats.httpLatency.push(performance.now() - t0);
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) {
      const pair = c.split(';')[0];
      if (pair.includes('kn_session=')) this.cookie = pair.endsWith('=') ? '' : pair;
    }
    bump(stats.http, String(res.status));
    return { status: res.status, json: res.status === 204 ? null : await res.json().catch(() => null) };
  }
}
const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
const pct = (arr, p) => (arr.length ? [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : NaN);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const must = (r, what) => {
  if (r.status < 200 || r.status >= 300) throw new Error(`${what} failed: HTTP ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};
async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// ---------------------------------------------------------------- setup
const tag = `lt${randomBytes(3).toString('hex')}`;
const admin = new Session();
const people = [];
const servers = [];
console.log(`Load test: ${USERS} people, ${DURATION} s, ${RATE} msg/s each, ${SERVERS} server(s) x ${CHANNELS} channel(s) against ${URL_}`);

must(await admin.call('POST', '/api/auth/login', { username: adminUser, password: adminPass }), 'admin sign-in');
const referral = must(await admin.call('POST', '/api/admin/referrals', { note: `load test ${tag}`, maxUses: USERS, expiresInDays: 1, count: 1 }), 'referral code').items[0].code;

for (let s = 0; s < SERVERS; s++) {
  const created = must(await admin.call('POST', '/api/servers', { name: `Load test ${tag} ${s + 1}` }), 'create server');
  const channels = [created.channels.find((c) => c.type === 'text')];
  for (let c = 1; c < CHANNELS; c++) channels.push(must(await admin.call('POST', `/api/servers/${created.server.id}/channels`, { name: `lt-${c + 1}`, type: 'text' }), 'create channel'));
  const invite = must(await admin.call('POST', `/api/servers/${created.server.id}/invites`, { maxUses: PER_SERVER, expiresInHours: 24 }), 'invite').code;
  servers.push({ id: created.server.id, name: created.server.name, channels: channels.map((c) => c.id), invite });
}

const password = `Lt-${randomBytes(9).toString('base64url')}-x9`;
console.log('Creating accounts...');
const t0 = performance.now();
await pool(Array.from({ length: USERS }, (_, i) => i), 8, async (i) => {
  const p = { i, name: `${tag}_${i}`, session: new Session(), server: servers[i % SERVERS], sent: 0, received: 0 };
  const reg = await p.session.call('POST', '/api/auth/register', { username: p.name, displayName: `Load ${i}`, password, referralCode: referral });
  if (reg.status !== 201) throw new Error(`register ${p.name} failed: HTTP ${reg.status} ${JSON.stringify(reg.json)}`);
  p.id = reg.json.user.id;
  must(await p.session.call('POST', `/api/invites/${p.server.invite}/join`), 'join');
  p.channel = p.server.channels[Math.floor(i / SERVERS) % CHANNELS];
  people[i] = p;
});
console.log(`  ${USERS} accounts ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// ---------------------------------------------------------------- run
const latency = [];
let delivered = 0;
let sentOk = 0;
let sentFail = 0;
let disconnects = 0;
let connectErrors = 0;
const expectedPerMessage = (p) => people.filter((q) => q.channel === p.channel && q !== p).length;
let expected = 0;

console.log('Connecting sockets...');
await pool(people, 50, async (p) => {
  await new Promise((resolve) => {
    const s = io(URL_, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie: p.session.cookie } });
    p.socket = s;
    s.on('connect_error', () => { connectErrors++; resolve(); });
    s.on('disconnect', (reason) => { if (reason !== 'io client disconnect') disconnects++; });
    s.on('message.new', (m) => {
      const parts = typeof m.content === 'string' ? m.content.split('|') : [];
      if (parts[0] !== tag || m.author?.id === p.id) return;
      p.received++;
      delivered++;
      latency.push(Date.now() - Number(parts[3]));
    });
    s.on('connect', () => s.emit('channel.subscribe', { channelId: p.channel }, () => resolve()));
  });
});
const connected = people.filter((p) => p.socket?.connected).length;
console.log(`  ${connected}/${USERS} connected (${connectErrors} refused)`);

console.log(`Chatting for ${DURATION} s...`);
const endAt = Date.now() + DURATION * 1000;
const progress = setInterval(() => process.stdout.write(`\r  sent ${sentOk}  delivered ${delivered}  failed ${sentFail}  dropped ${disconnects}   `), 1000);
await Promise.all(
  people.map(async (p) => {
    await sleep(Math.random() * (1000 / RATE)); // spread the first message
    let seq = 0;
    while (Date.now() < endAt) {
      const content = `${tag}|${p.i}|${seq++}|${Date.now()}`;
      const r = await p.session.call('POST', `/api/channels/${p.channel}/messages`, { content });
      if (r.status === 201) { sentOk++; p.sent++; expected += expectedPerMessage(p); } else sentFail++;
      await sleep((1000 / RATE) * (0.7 + Math.random() * 0.6));
    }
  }),
);
await sleep(2000); // let the last deliveries arrive
clearInterval(progress);
process.stdout.write('\n');

// ---------------------------------------------------------------- report
const lost = Math.max(0, expected - delivered);
const result = {
  people: USERS,
  connected,
  messagesSent: sentOk,
  sendFailures: sentFail,
  delivered,
  expectedDeliveries: expected,
  notDelivered: lost,
  droppedConnections: disconnects,
  deliveryMs: { p50: Math.round(pct(latency, 50)), p95: Math.round(pct(latency, 95)), p99: Math.round(pct(latency, 99)), max: Math.round(Math.max(...latency, 0)) },
  requestMs: { p50: Math.round(pct(stats.httpLatency, 50)), p95: Math.round(pct(stats.httpLatency, 95)), p99: Math.round(pct(stats.httpLatency, 99)) },
  httpStatus: Object.fromEntries(stats.http),
};
console.log('\nResult');
console.log(JSON.stringify(result, null, 2));

// ---------------------------------------------------------------- clean up
if (!flag('keep')) {
  console.log('Cleaning up (accounts, messages, servers)...');
  for (const p of people) p.socket?.disconnect();
  await pool(people, 8, (p) => p.session.call('POST', '/api/auth/delete-account', { password, deleteMessages: true }));
  for (const s of servers) await admin.call('DELETE', `/api/servers/${s.id}`, { confirmName: s.name });
  console.log('  done');
} else {
  console.log(`Left in place (prefix ${tag}, password ${password}).`);
}

const bad = connected < USERS || sentFail / Math.max(1, sentOk + sentFail) > 0.01 || lost / Math.max(1, expected) > 0.01 || result.deliveryMs.p95 > MAX_P95;
console.log(bad ? '\nFAILED: some limit above was not met (connections, errors above 1%, lost messages above 1%, or slow delivery).' : '\nPASSED');
process.exit(bad ? 1 : 0);
