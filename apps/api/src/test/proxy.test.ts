import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { createRuntime, type Runtime } from '../bootstrap';
import { loadConfig } from '../config';

/** Behind Caddy only the address Caddy saw may be believed: a client must not pick its own IP with X-Forwarded-For. */
let rt: Runtime;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  const config = loadConfig({ NODE_ENV: 'test', TRUST_PROXY: '1', GLOBAL_RATE_PER_MIN: '60', ARGON_MEMORY_KIB: '1024', ARGON_TIME_COST: '1' });
  rt = await createRuntime(config);
  app = await buildApp(rt.ctx);
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app.close();
  await rt.close();
});

describe('proxy headers', () => {
  it('counts a client by the address the proxy appended, whatever it put in front of it', async () => {
    let limited = 0;
    for (let i = 0; i < 70; i++) {
      const res = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '172.18.0.5', headers: { 'x-forwarded-for': `203.0.113.${i}, 198.51.100.9` } });
      if (res.statusCode === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it('still tells different clients apart', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health', remoteAddress: '172.18.0.5', headers: { 'x-forwarded-for': '198.51.100.77' } });
    expect(res.statusCode).toBe(200);
  });
});
