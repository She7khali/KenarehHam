import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { keyBytes } from './push';

/** Loads public/sw.js in a sandbox with a fake service-worker scope, so its rules can be tested without a browser. */
function loadWorker() {
  const handlers: Record<string, (e: any) => void> = {};
  const store = new Map<string, Map<string, any>>();
  const cacheApi = {
    keys: async () => [...store.keys()],
    delete: async (n: string) => store.delete(n),
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      const m = store.get(name)!;
      return { match: async (r: any) => m.get(typeof r === 'string' ? r : r.url), put: async (r: any, res: any) => void m.set(typeof r === 'string' ? r : r.url, res), keys: async () => [...m.keys()].map((url) => ({ url })), delete: async (r: any) => m.delete(r.url) };
    },
  };
  const shown: Array<{ title: string; options: any }> = [];
  const windows: any[] = [];
  const opened: string[] = [];
  const self: any = {
    location: { origin: 'https://chat.test' },
    addEventListener: (t: string, h: (e: any) => void) => (handlers[t] = h),
    skipWaiting: vi.fn(),
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async (u: string) => void opened.push(u) },
    registration: { showNotification: async (title: string, options: any) => void shown.push({ title, options }) },
  };
  const network = vi.fn(async (_req: any) => ({ ok: true, headers: new Headers({ 'content-type': 'text/html' }), clone() { return this; } }));
  const code = readFileSync(join(__dirname, '../../public/sw.js'), 'utf8');
  new Function('self', 'caches', 'fetch', 'Response', code)(self, cacheApi, network, class { constructor(public body: string, public init: any) {} });
  /** run a fetch event; resolves to whether the worker took the request over */
  const fetchEvent = async (url: string, method = 'GET', mode = 'cors') => {
    let handled = false;
    let result: unknown;
    handlers.fetch({ request: { url, method, mode }, respondWith: (p: Promise<unknown>) => ((handled = true), (result = p)) });
    if (handled) await result;
    return handled;
  };
  const waitEvent = async (type: string, e: any) => {
    let p: Promise<unknown> = Promise.resolve();
    handlers[type]({ ...e, waitUntil: (x: Promise<unknown>) => (p = x) });
    await p;
  };
  return { fetchEvent, waitEvent, network, shown, windows, opened, store };
}

describe('service worker: what it may keep', () => {
  it('never touches the API, realtime, voice, its own file, other sites, or anything but GET', async () => {
    const w = loadWorker();
    for (const url of ['https://chat.test/api/channels/1/messages', 'https://chat.test/api/auth/me', 'https://chat.test/socket.io/?EIO=4', 'https://chat.test/rtc/v1', 'https://chat.test/sw.js', 'https://other.example/assets/x.js']) {
      expect(await w.fetchEvent(url), url).toBe(false);
      expect(await w.fetchEvent(url, 'GET', 'navigate'), url + ' (opened as a page)').toBe(false);
    }
    expect(await w.fetchEvent('https://chat.test/assets/x.js', 'POST')).toBe(false);
    expect(w.network).not.toHaveBeenCalled();
    expect(w.store.size).toBe(0);
  });

  it('keeps hashed app files and serves them from the cache the second time', async () => {
    const w = loadWorker();
    expect(await w.fetchEvent('https://chat.test/assets/index-abc123.js')).toBe(true);
    expect(w.network).toHaveBeenCalledTimes(1);
    expect(await w.fetchEvent('https://chat.test/assets/index-abc123.js')).toBe(true);
    expect(w.network).toHaveBeenCalledTimes(1);
    expect([...w.store.keys()]).toEqual(['kn-assets-v1']);
  });

  it('keeps only the app shell for page loads, and shows it when offline', async () => {
    const w = loadWorker();
    await w.fetchEvent('https://chat.test/dm/123', 'GET', 'navigate');
    expect([...w.store.get('kn-shell-v1')!.keys()]).toEqual(['/__shell']);
    w.network.mockRejectedValueOnce(new Error('offline'));
    expect(await w.fetchEvent('https://chat.test/dm/123', 'GET', 'navigate')).toBe(true);
  });
});

describe('service worker: notifications', () => {
  it('shows what the server sent, without adding anything', async () => {
    const w = loadWorker();
    await w.waitEvent('push', { data: { json: () => ({ kind: 'dm', title: 'Kenareham', body: 'New message', url: '/dm/9', tag: 'dm' }) } });
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0].title).toBe('Kenareham');
    expect(w.shown[0].options).toMatchObject({ body: 'New message', tag: 'dm', data: { url: '/dm/9' } });
  });

  it('stays silent while the app is open and in front, except for the test notification', async () => {
    const w = loadWorker();
    w.windows.push({ url: 'https://chat.test/', visibilityState: 'visible', focused: true });
    await w.waitEvent('push', { data: { json: () => ({ kind: 'dm', body: 'New message', url: '/dm/9' }) } });
    expect(w.shown).toHaveLength(0);
    await w.waitEvent('push', { data: { json: () => ({ kind: 'test', body: 'Works', url: '/account' }) } });
    expect(w.shown).toHaveLength(1);
  });

  it('survives an empty or broken push message', async () => {
    const w = loadWorker();
    await w.waitEvent('push', { data: null });
    await w.waitEvent('push', { data: { json: () => { throw new Error('bad json'); } } });
    expect(w.shown).toHaveLength(2);
    expect(w.shown[0].title).toBe('Kenareham');
  });

  it('only ever opens pages of this site when a notification is clicked', async () => {
    const w = loadWorker();
    const click = (url: unknown) => w.waitEvent('notificationclick', { notification: { close: () => {}, data: { url } } });
    await click('/dm/9');
    await click('https://evil.example/phish');
    await click('//evil.example');
    await click(undefined);
    expect(w.opened).toEqual(['/dm/9', '/', '/', '/']);
  });

  it('focuses the open window and asks it to navigate instead of opening a second one', async () => {
    const w = loadWorker();
    const win = { url: 'https://chat.test/', focus: vi.fn(async () => {}), postMessage: vi.fn() };
    w.windows.push(win);
    await w.waitEvent('notificationclick', { notification: { close: () => {}, data: { url: '/dm/9' } } });
    expect(win.focus).toHaveBeenCalled();
    expect(win.postMessage).toHaveBeenCalledWith({ type: 'navigate', path: '/dm/9' });
    expect(w.opened).toEqual([]);
  });
});

describe('push subscription key', () => {
  it('decodes the server key from base64url', () => {
    const bytes = keyBytes('BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM');
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(0x04); // an uncompressed P-256 point
  });
});
