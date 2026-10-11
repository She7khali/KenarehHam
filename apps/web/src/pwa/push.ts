import { api } from '../api';

/** Browser side of push notifications: permission, subscribing, and keeping the server's copy up to date. */

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob((base64Url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

export interface PushConfig {
  enabled: boolean;
  publicKey: string | null;
}

export const fetchPushConfig = () => api.get<PushConfig>('/api/push/config');

/** What this browser currently has: is a subscription there, and is the permission granted, denied or not asked. */
export async function browserPushState(): Promise<{ supported: boolean; permission: NotificationPermission | 'unsupported'; subscribed: boolean }> {
  if (!pushSupported()) return { supported: false, permission: 'unsupported', subscribed: false };
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return { supported: true, permission: Notification.permission, subscribed: !!sub };
}

async function send(sub: PushSubscription, lang: string) {
  const json = sub.toJSON();
  await api.post('/api/push/subscribe', { endpoint: json.endpoint, keys: json.keys, lang });
}

/** Ask permission, subscribe and tell the server. Throws a short code the UI can translate. */
export async function enablePush(lang: string): Promise<void> {
  if (!pushSupported()) throw new Error('unsupported');
  const reg = await registration();
  if (!reg) throw new Error('no_worker'); // development build, or the browser refused the service worker
  const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (perm !== 'granted') throw new Error('denied');
  const cfg = await fetchPushConfig();
  if (!cfg.enabled || !cfg.publicKey) throw new Error('server_off');
  const existing = await reg.pushManager.getSubscription();
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.publicKey) }));
  await send(sub, lang);
}

export async function disablePush(): Promise<void> {
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return;
  await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/**
 * After sign-in (and when the language changes): if this browser already has a subscription, register it for the
 * current login session again. The server forgets a device when its session ends.
 */
export async function syncPush(lang: string): Promise<void> {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const reg = await registration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await send(sub, lang);
  } catch {
    /* offline, push switched off by the owner, or not signed in: nothing to do */
  }
}
