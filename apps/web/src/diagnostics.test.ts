import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from './api';
import { buildDiagnostics, describeError, isNoise, recentEvents, recordEvent, reportProblem, resetDiagnostics, setAppVersion } from './diagnostics';

type Call = { url: string; init?: RequestInit };
let calls: Call[];
let respond: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  resetDiagnostics();
  calls = [];
  respond = () => new Response(null, { status: 204 });
  vi.stubGlobal('location', { pathname: '/channels/abc', search: '?q=secret-search-word' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return respond(url);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const reports = () => calls.filter((c) => c.url === '/api/client-log').map((c) => JSON.parse(String(c.init!.body)));

describe('the memory of recent trouble', () => {
  it('keeps the newest 40 events, one line each', () => {
    for (let i = 0; i < 60; i++) recordEvent('api', `event ${i}`);
    const e = recentEvents();
    expect(e).toHaveLength(40);
    expect(e[0].message).toBe('event 20');
    expect(e[39].message).toBe('event 59');
    recordEvent('x', 'two\nlines   and  spaces');
    expect(recentEvents().at(-1)!.message).toBe('two lines and spaces');
  });

  it('describes errors, plain objects and strings', () => {
    expect(describeError(new TypeError('boom'))).toMatchObject({ message: 'boom', name: 'TypeError' });
    expect(describeError({ message: 'm', name: 'N' })).toEqual({ message: 'm', name: 'N' });
    expect(describeError('text').message).toBe('text');
    expect(describeError(undefined).message).toBe('undefined');
  });

  it('ignores browser noise', () => {
    expect(isNoise('ResizeObserver loop completed with undelivered notifications.')).toBe(true);
    expect(isNoise('Script error.', '')).toBe(true);
    expect(isNoise('x', 'chrome-extension://abc/content.js')).toBe(true);
    expect(isNoise('Cannot read properties of undefined', 'https://chat.example/assets/index-1.js')).toBe(false);
  });
});

describe('reporting a problem to the server', () => {
  it('sends one small, well-formed report with the page (without its query string) and the version', async () => {
    setAppVersion('1.2.0');
    await reportProblem('voice', Object.assign(new Error('Permission denied'), { name: 'NotAllowedError', stack: 'x'.repeat(3000) }), 'mic-on-join', { room: 'vc:1', n: 3, ok: false, nothing: undefined });
    expect(calls).toHaveLength(1);
    expect(calls[0].init!.method).toBe('POST');
    const body = reports()[0];
    expect(body.page).toBe('/channels/abc');
    expect(body.version).toBe('1.2.0');
    expect(body.events).toHaveLength(1);
    const e = body.events[0];
    expect(e).toMatchObject({ kind: 'voice', message: 'Permission denied', name: 'NotAllowedError', area: 'mic-on-join' });
    expect(e.stack.length).toBe(1500);
    expect(e.data).toMatchObject({ room: 'vc:1', n: 3, ok: false, mic_permission: 'unknown' }); // media context is added for voice problems
    expect(Object.keys(e.data)).not.toContain('nothing');
    expect(JSON.stringify(body)).not.toContain('secret-search-word');
    expect(recentEvents().at(-1)!.message).toBe('mic-on-join: NotAllowedError: Permission denied');
  });

  it('keeps every field within what the server accepts', async () => {
    await reportProblem('error', new Error('m'.repeat(900)), 'a'.repeat(100), { ['k'.repeat(60)]: 'v'.repeat(500) });
    const e = reports()[0].events[0];
    expect(e.message.length).toBeLessThanOrEqual(300);
    expect(e.area.length).toBeLessThanOrEqual(40);
    for (const [k, v] of Object.entries(e.data as Record<string, string>)) {
      expect(k.length).toBeLessThanOrEqual(30);
      expect(String(v).length).toBeLessThanOrEqual(160);
    }
  });

  it('sends the same problem only once a minute, and at most ten reports per page load', async () => {
    await reportProblem('error', new Error('same'), 'x');
    await reportProblem('error', new Error('same'), 'x');
    expect(calls).toHaveLength(1);
    for (let i = 0; i < 20; i++) await reportProblem('error', new Error(`different ${i}`), 'x');
    expect(calls).toHaveLength(10);
    // everything is still remembered for the diagnostics
    expect(recentEvents().length).toBe(22);
  });

  it('never throws when the server cannot be reached', async () => {
    respond = () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(reportProblem('network', new TypeError('Failed to fetch'), 'fetch')).resolves.toBeUndefined();
  });
});

describe('what the API client does with a failure', () => {
  it('remembers the reference of an unexpected error and shows it on the error', async () => {
    respond = () => new Response(JSON.stringify({ error: { code: 'internal', message: 'Something went wrong.', requestId: '3fa9c01b' } }), { status: 500, headers: { 'content-type': 'application/json', 'x-request-id': '3fa9c01b' } });
    const err = (await api.get('/api/things?q=private').catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(500);
    expect(err.requestId).toBe('3fa9c01b');
    expect(recentEvents().at(-1)!.message).toBe('GET /api/things -> 500 internal ref 3fa9c01b');
    expect(JSON.stringify(recentEvents())).not.toContain('private');
    // the server wrote this one itself: no second report
    expect(reports()).toHaveLength(0);
  });

  it('reports answers that the app did not write (a proxy error page) and lost connections', async () => {
    respond = () => new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' });
    await api.get('/api/health').catch(() => {});
    const r = reports();
    expect(r).toHaveLength(1);
    expect(r[0].events[0]).toMatchObject({ kind: 'api', area: 'proxy' });
    expect(r[0].events[0].data).toMatchObject({ status: 502, route: '/api/health' });

    resetDiagnostics();
    calls.length = 0;
    respond = () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(api.get('/api/anything')).rejects.toThrow('Failed to fetch');
    expect(reports()[0].events[0]).toMatchObject({ kind: 'network', area: 'fetch' });
  });

  it('does not report the normal "no" answers: the server has them in its own log', async () => {
    respond = () => new Response(JSON.stringify({ error: { code: 'forbidden', message: 'no' } }), { status: 403 });
    await api.get('/api/x').catch(() => {});
    expect(reports()).toHaveLength(0);
    expect(recentEvents().at(-1)!.message).toContain('403 forbidden');
  });
});

describe('the text people copy', () => {
  it('lists the environment, the server checks and the recent events, and nothing personal', async () => {
    setAppVersion('1.2.0');
    respond = (url) => new Response('{}', { status: url === '/api/voice/config' ? 401 : 200, headers: { 'x-request-id': 'abcd1234', date: new Date().toUTCString() } });
    recordEvent('api', 'POST /api/voice/join -> 503 voice_unavailable ref 11112222');
    const text = await buildDiagnostics({ user: { id: '01HXYZ', role: 'admin' }, realtimeConnected: false, language: 'fa' });
    expect(text).toContain('KENAREHAM DIAGNOSTICS');
    expect(text).toContain('no messages, no names, no passwords');
    expect(text).toContain('app:         1.2.0');
    expect(text).toContain('account:     id=01HXYZ role=admin');
    expect(text).toContain('page:        /channels/abc');
    expect(text).toContain('language:    fa');
    expect(text).toContain('live link:   NOT connected');
    expect(text).toMatch(/\/api\/health\s+200 in \d+ ms \(ref abcd1234\)/);
    expect(text).toMatch(/\/api\/voice\/config\s+401 in/);
    expect(text).toContain('POST /api/voice/join -> 503 voice_unavailable ref 11112222');
    expect(text).not.toContain('secret-search-word');
  });

  it('says plainly when the server cannot be reached or the clock is wrong', async () => {
    respond = () => {
      throw new TypeError('Failed to fetch');
    };
    expect(await buildDiagnostics()).toMatch(/\/api\/health\s+FAILED \(TypeError: Failed to fetch\)/);

    respond = () => new Response('{}', { status: 200, headers: { date: new Date(Date.now() - 3 * 3600_000).toUTCString() } });
    expect(await buildDiagnostics()).toMatch(/WARNING: this device's clock is \d+ s ahead of the server's/);
  });
});

describe('catching what nobody handled', () => {
  it('reports real errors, ignores noise, and keeps server-answered API failures out of the reports', async () => {
    vi.resetModules();
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    const original = { error: console.error, warn: console.warn };
    console.error = () => {}; // the app's console patch calls the original: keep the test output quiet
    console.warn = () => {};
    const d = await import('./diagnostics');
    d.installGlobalHandlers();
    d.installGlobalHandlers(); // installing twice must not double every report
    const fire = (type: string, extra: Record<string, unknown>) => target.dispatchEvent(Object.assign(new Event(type), extra));
    const settle = () => new Promise((r) => setTimeout(r, 20));

    fire('error', { message: 'ResizeObserver loop completed with undelivered notifications.', filename: '', lineno: 0, colno: 0 });
    fire('error', { message: 'Script error.', filename: '', lineno: 0, colno: 0 });
    fire('error', { message: 'x is not a function', filename: 'https://chat.example/assets/index-9.js', lineno: 4, colno: 7, error: new TypeError('x is not a function') });
    fire('unhandledrejection', { reason: { status: 403, message: 'forbidden' } }); // the server wrote that one down itself
    fire('unhandledrejection', { reason: Object.assign(new Error('aborted'), { name: 'AbortError' }) });
    fire('unhandledrejection', { reason: new Error('nobody caught this') });
    await settle();

    const sent = reports().map((r) => r.events[0]);
    expect(sent.map((e) => `${e.kind}:${e.message}`)).toEqual(['error:x is not a function', 'rejection:nobody caught this']);
    expect(sent[0].data).toMatchObject({ file: 'index-9.js', line: 4, col: 7 });
    expect(d.recentEvents().map((e) => e.kind)).toContain('api'); // the 403 is remembered for the diagnostics

    console.error('console problem', new Error('inner'));
    expect(d.recentEvents().at(-1)).toMatchObject({ kind: 'console.error' });
    expect(d.recentEvents().at(-1)!.message).toBe('console problem Error: inner');
    expect(reports()).toHaveLength(2); // console output is never sent
    console.error = original.error;
    console.warn = original.warn;
  });
});
