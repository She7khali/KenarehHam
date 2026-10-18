import webpush from 'web-push';

/** Where to deliver one push message (what the browser gave us when the person allowed notifications). */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface Vapid {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/** ok: delivered to the push service; gone: the browser unsubscribed (remove it); failed: try again later. */
export type PushResult = 'ok' | 'gone' | 'failed';

export interface PushSender {
  send(target: PushTarget, payload: string, vapid: Vapid, opts: { ttlSec: number; urgency: 'normal' | 'high' }): Promise<PushResult>;
}

/**
 * The browser vendors' push services. A subscription's endpoint is chosen by the person's browser, so without this
 * list anybody could register `http://postgres:5432` or a cloud metadata address and make the server call it.
 */
const PUSH_HOSTS: RegExp[] = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge, Brave, Opera, Samsung Internet, Firefox on Android uses Mozilla
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/, // Safari and installed web apps on iOS/macOS
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, // legacy Edge
];

export function isAllowedPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return false;
  return PUSH_HOSTS.some((re) => re.test(url.hostname));
}

/** Real delivery through the `web-push` library (RFC 8030 + VAPID + aes128gcm payload encryption). */
export class WebPushSender implements PushSender {
  /** `onError` hears what the push service answered when delivery fails (for the push log) */
  constructor(private onError?: (info: Record<string, unknown>) => void) {}

  async send(target: PushTarget, payload: string, vapid: Vapid, opts: { ttlSec: number; urgency: 'normal' | 'high' }): Promise<PushResult> {
    try {
      await webpush.sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, {
        vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        TTL: opts.ttlSec,
        urgency: opts.urgency,
        timeout: 8000,
      });
      return 'ok';
    } catch (err) {
      const e = err as { statusCode?: number; body?: string; message?: string; code?: string };
      const status = e.statusCode;
      let host = '?';
      try {
        host = new URL(target.endpoint).hostname;
      } catch {
        /* keep ? */
      }
      this.onError?.({ host, status, code: e.code, reason: status === 404 || status === 410 ? 'subscription_gone' : (e.body ?? e.message ?? '').slice(0, 160) });
      return status === 404 || status === 410 ? 'gone' : 'failed';
    }
  }
}

export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  return webpush.generateVAPIDKeys();
}
