/**
 * What the browser can tell the person who runs the server when something goes wrong:
 *  - a short memory of recent trouble (never sent anywhere by itself),
 *  - reports of real problems (a crashed screen, a refused microphone, a call that could not connect) to the server's
 *    `client` log, a few per page load,
 *  - the "diagnostics" text the person can copy and paste to their administrator.
 *
 * Nothing here ever includes message text, names or passwords.
 */

export type ClientKind = 'error' | 'rejection' | 'render' | 'voice' | 'api' | 'network' | 'info';
export type ProblemData = Record<string, string | number | boolean | undefined>;

export interface DiagEvent {
  at: number;
  kind: string;
  message: string;
}

const MAX_EVENTS = 40;
/** at most this many reports per page load, and the same problem at most once a minute */
const MAX_REPORTS = 10;
const REPEAT_MS = 60_000;

let events: DiagEvent[] = [];
let reported = 0;
let lastSent = new Map<string, number>();
let appVersion = '';

export function setAppVersion(v: string): void {
  appVersion = v;
}

/** For tests. */
export function resetDiagnostics(): void {
  events = [];
  reported = 0;
  lastSent = new Map();
  appVersion = '';
}

export function recordEvent(kind: string, message: string): void {
  events.push({ at: Date.now(), kind, message: message.replace(/\s+/g, ' ').slice(0, 240) });
  if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
}

export const recentEvents = (): DiagEvent[] => [...events];

export function describeError(e: unknown): { message: string; name?: string; stack?: string } {
  if (e instanceof Error) return { message: e.message || e.name, name: e.name, stack: e.stack };
  if (e && typeof e === 'object') {
    const x = e as { message?: unknown; name?: unknown };
    return { message: typeof x.message === 'string' ? x.message : 'non-error object', name: typeof x.name === 'string' ? x.name : undefined };
  }
  return { message: String(e) };
}

/** Browser noise that says nothing about this app. */
export function isNoise(message: string, filename?: string): boolean {
  if (/ResizeObserver loop/i.test(message)) return true;
  if (message === 'Script error.' && !filename) return true; // a script from another origin: no details available
  if (filename && /^(chrome|moz|safari|webkit)-extension:/.test(filename)) return true;
  return false;
}

async function permissionState(name: string): Promise<string> {
  try {
    const res = await (navigator as Navigator).permissions.query({ name: name as PermissionName });
    return res.state;
  } catch {
    return 'unknown';
  }
}

/** Counts only: the names of the devices are never read. */
async function deviceCounts(): Promise<{ audioIn: number; videoIn: number; audioOut: number } | null> {
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    return {
      audioIn: list.filter((d) => d.kind === 'audioinput').length,
      videoIn: list.filter((d) => d.kind === 'videoinput').length,
      audioOut: list.filter((d) => d.kind === 'audiooutput').length,
    };
  } catch {
    return null;
  }
}

async function mediaContext(): Promise<ProblemData> {
  const counts = await deviceCounts();
  return {
    mic_permission: await permissionState('microphone'),
    camera_permission: await permissionState('camera'),
    secure_context: typeof isSecureContext === 'boolean' ? isSecureContext : undefined,
    audio_inputs: counts?.audioIn,
    video_inputs: counts?.videoIn,
  };
}

function clean(data: ProblemData): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    out[k.slice(0, 30)] = typeof v === 'string' ? v.slice(0, 160) : v;
  }
  return out;
}

/**
 * Remember a problem and tell the server about it (its `client` log). Never throws, never blocks the app, and sends at
 * most a handful per page load so a loop cannot flood the server.
 */
export async function reportProblem(kind: ClientKind, err: unknown, area?: string, data: ProblemData = {}): Promise<void> {
  const d = describeError(err);
  recordEvent(kind, `${area ? `${area}: ` : ''}${d.name ? `${d.name}: ` : ''}${d.message}`);
  const key = `${kind}|${area ?? ''}|${d.message}`.slice(0, 200);
  const now = Date.now();
  if (reported >= MAX_REPORTS || now - (lastSent.get(key) ?? 0) < REPEAT_MS) return;
  lastSent.set(key, now);
  reported++;
  try {
    const extra = kind === 'voice' ? await mediaContext() : {};
    await fetch('/api/client-log', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [{ kind, message: d.message.slice(0, 300), name: d.name?.slice(0, 60), stack: d.stack?.slice(0, 1500), area: area?.slice(0, 40), data: clean({ ...extra, ...data }) }],
        page: typeof location !== 'undefined' ? location.pathname.slice(0, 100) : undefined,
        version: appVersion || undefined,
      }),
    });
  } catch {
    /* the server may be the very thing that is down */
  }
}

let installed = false;
/** Catch errors nobody handled, and keep a short memory of console errors for the diagnostics. */
export function installGlobalHandlers(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (ev) => {
    if (isNoise(ev.message, ev.filename)) return;
    void reportProblem('error', ev.error ?? ev.message, 'window', { file: (ev.filename ?? '').split('/').pop(), line: ev.lineno, col: ev.colno });
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason as { status?: number; name?: string } | undefined;
    if (r?.name === 'AbortError') return;
    // an API answer the code did not handle: the server has already logged it (with the same request id)
    if (typeof r?.status === 'number' && r.status < 500) {
      recordEvent('api', describeError(ev.reason).message);
      return;
    }
    void reportProblem('rejection', ev.reason, 'promise');
  });
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      recordEvent(`console.${level}`, args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : '[object]')).join(' '));
      original(...args);
    };
  }
}

// ---- the text people copy -------------------------------------------------------------------------------------------------

async function probe(path: string): Promise<string> {
  const started = performance.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal: ctl.signal });
    const ms = Math.round(performance.now() - started);
    const rid = res.headers.get('x-request-id');
    const date = res.headers.get('date');
    const skew = date ? Math.round((Date.parse(date) - Date.now()) / 1000) : null;
    return `${res.status} in ${ms} ms${rid ? ` (ref ${rid})` : ''}${skew !== null && Math.abs(skew) > 60 ? `  WARNING: this device's clock is ${Math.abs(skew)} s ${skew > 0 ? 'behind' : 'ahead of'} the server's` : ''}`;
  } catch (e) {
    return `FAILED (${describeError(e).name ?? 'error'}: ${describeError(e).message.slice(0, 80)})`;
  } finally {
    clearTimeout(timer);
  }
}

export interface DiagContext {
  /** the signed-in account: its id (not its name) and role, so the administrator can search the logs */
  user?: { id: string; role: string } | null;
  realtimeConnected?: boolean;
  language?: string;
}

const two = (n: number) => String(n).padStart(2, '0');
const clock = (ms: number) => {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

export async function buildDiagnostics(ctx: DiagContext = {}): Promise<string> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const conn = (nav as unknown as { connection?: { effectiveType?: string; downlink?: number; rtt?: number } } | undefined)?.connection;
  const [mic, cam, notif, counts, health, config, voice] = await Promise.all([
    permissionState('microphone'),
    permissionState('camera'),
    permissionState('notifications'),
    deviceCounts(),
    probe('/api/health'),
    probe('/api/public-config'),
    probe('/api/voice/config'),
  ]);
  let workers = 'not supported';
  try {
    if (nav && 'serviceWorker' in nav) {
      const regs = await nav.serviceWorker.getRegistrations();
      workers = `${regs.length} registered, ${nav.serviceWorker.controller ? 'controlling this page' : 'not controlling this page'}`;
    }
  } catch {
    workers = 'unknown';
  }
  const standalone = typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
  const lines = [
    `KENAREHAM DIAGNOSTICS  ${new Date().toISOString()}`,
    'Technical details only: no messages, no names, no passwords.',
    '',
    `app:         ${appVersion || 'unknown'}${standalone ? ' (installed app)' : ' (browser tab)'}`,
    `account:     ${ctx.user ? `id=${ctx.user.id} role=${ctx.user.role}` : 'not signed in'}`,
    `page:        ${typeof location !== 'undefined' ? location.pathname : '?'}`,
    `language:    ${ctx.language ?? '?'}   time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
    `browser:     ${nav?.userAgent ?? '?'}`,
    `screen:      ${typeof innerWidth === 'number' ? `${innerWidth}x${innerHeight} @${devicePixelRatio}x` : '?'}`,
    `secure page: ${typeof isSecureContext === 'boolean' ? isSecureContext : '?'} (microphone, camera and the app install need a secure page)`,
    `online:      ${nav?.onLine ?? '?'}${conn ? `   connection: ${conn.effectiveType ?? '?'} ${conn.downlink ?? '?'} Mb/s rtt ${conn.rtt ?? '?'} ms` : ''}`,
    `live link:   ${ctx.realtimeConnected === undefined ? 'unknown' : ctx.realtimeConnected ? 'connected' : 'NOT connected'}`,
    `microphone:  permission ${mic}, ${counts ? `${counts.audioIn} input(s), ${counts.audioOut} output(s)` : 'devices unknown'}`,
    `camera:      permission ${cam}, ${counts ? `${counts.videoIn} device(s)` : 'devices unknown'}`,
    `notifications: permission ${notif}${typeof Notification !== 'undefined' ? ` (${Notification.permission})` : ''}`,
    `voice calls: WebRTC ${typeof RTCPeerConnection !== 'undefined' ? 'available' : 'MISSING'}, WebSocket ${typeof WebSocket !== 'undefined' ? 'available' : 'MISSING'}`,
    `service worker: ${workers}`,
    '',
    'server:',
    `  /api/health         ${health}`,
    `  /api/public-config  ${config}`,
    `  /api/voice/config   ${voice}`,
    '',
    `recent events (newest last, ${events.length}):`,
    ...(events.length ? events.map((e) => `  ${clock(e.at)} ${e.kind.padEnd(9)} ${e.message}`) : ['  none']),
  ];
  return lines.join('\n');
}

// ---- device checks ----------------------------------------------------------------------------------------------------

/** Ask for the microphone or camera for a moment, then let go. Tells the person (and the log) what the browser answered. */
export async function checkDevice(kind: 'microphone' | 'camera'): Promise<{ ok: true } | { ok: false; name: string; message: string }> {
  const area = kind === 'microphone' ? 'mic-check' : 'camera-check';
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    const message = 'This page cannot use media devices (it is not served over HTTPS, or the browser is too old).';
    void reportProblem('voice', new Error(message), area);
    return { ok: false, name: 'NotSupportedError', message };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia(kind === 'microphone' ? { audio: true } : { video: true });
    stream.getTracks().forEach((t) => t.stop());
    recordEvent('device', `${area}: ok`);
    return { ok: true };
  } catch (e) {
    const d = describeError(e);
    void reportProblem('voice', e, area);
    return { ok: false, name: d.name ?? 'Error', message: d.message };
  }
}
