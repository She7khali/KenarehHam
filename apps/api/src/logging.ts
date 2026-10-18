import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Logging. Every kind of event goes to its own file (and its own rotation), one line per event:
 *
 *   2026-10-18T10:15:03.123Z WARN  auth.login.failed req=3fa9c01b ip=203.0.113.9 reason=bad_password
 *
 * Lines are `key=value` text (greppable, readable, easy to paste). A line never holds message text, passwords,
 * tokens or cookies: values under suspicious key names are replaced and long token-like strings are masked.
 * Logging can never break the app: if the folder cannot be written the files are skipped (a warning goes to stderr)
 * and the lines still reach the container log.
 */

export type Level = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export const CATEGORIES = [
  'app', // start, stop, configuration, health of the dependencies
  'http', // one line per request
  'admin', // changes made through the admin area
  'auth', // sign-in, sign-out, registration, passwords, two-step
  'security', // refused requests: rate limits, forbidden, wrong origin
  'error', // unexpected failures, each with an id and a stack
  'realtime', // live connections (Socket.IO)
  'voice', // voice and video rooms, LiveKit calls
  'push', // push notifications
  'files', // uploads and the antivirus
  'jobs', // background maintenance
  'client', // problems reported by people's browsers
] as const;
export type Category = (typeof CATEGORIES)[number];

export type Fields = Record<string, unknown>;

export interface CategoryLogger {
  debug(event: string, fields?: Fields): void;
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  error(event: string, fields?: Fields): void;
}

export type Logs = { readonly [C in Category]: CategoryLogger } & {
  /** the folder the files go to, or null when only the container log is used */
  readonly dir: string | null;
  /** why file logging is off or failing, or null */
  problem(): string | null;
  /** write everything that is buffered right now */
  flush(): void;
  close(): void;
};

/** What the current request is: set once per HTTP request, added to every line written while handling it. */
export interface RequestContext {
  req: string;
  user?: string;
}
export const requestContext = new AsyncLocalStorage<RequestContext>();

// ---- formatting ---------------------------------------------------------------------------------------------------------

const SECRET_KEY = /pass(word)?|secret|token|cookie|authoriz|api[_-]?key|private|master|bearer|session|credential/i;
const LONG_TOKEN = /[A-Za-z0-9_-]{40,}/g;

function scrub(s: string, max: number): string {
  const masked = s.replace(LONG_TOKEN, '[token]');
  return masked.length > max ? `${masked.slice(0, max)}…` : masked;
}

function needsQuotes(s: string): boolean {
  return s === '' || /[\s"=\\]/.test(s) || /[^\x20-\x7e]/.test(s);
}

function formatValue(v: unknown, max = 400): string {
  let s: string;
  if (typeof v === 'string') s = scrub(v, max);
  else if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  else if (v instanceof Date) return v.toISOString();
  else {
    try {
      s = scrub(JSON.stringify(v, (k, x) => (k && SECRET_KEY.test(k) ? '[redacted]' : typeof x === 'bigint' ? String(x) : x)) ?? 'null', max);
    } catch {
      s = '[unprintable]';
    }
  }
  return needsQuotes(s) ? JSON.stringify(s) : s;
}

const KEY_OK = /^[A-Za-z0-9_.-]{1,40}$/;

export function formatLine(now: Date, level: Level, name: string, fields: Fields): string {
  let out = `${now.toISOString()} ${level.toUpperCase().padEnd(5)} ${name}`;
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || !KEY_OK.test(k)) continue;
    out += ` ${k}=${SECRET_KEY.test(k) ? '[redacted]' : formatValue(v, k === 'stack' ? 1500 : 400)}`;
  }
  return `${out}\n`;
}

/** Fields that describe an error: the message, the chain of causes (database drivers wrap the real reason), a short stack. */
export function errFields(err: unknown): Fields {
  const chain: string[] = [];
  let e: unknown = err;
  let name: string | undefined;
  let code: string | undefined;
  for (let depth = 0; e && depth < 5; depth++) {
    const x = e as { message?: string; code?: string; name?: string; cause?: unknown };
    if (depth === 0) {
      name = x.name;
      code = x.code;
    }
    chain.push(x.code && depth > 0 ? `${x.message ?? String(e)} [${x.code}]` : (x.message ?? String(e)));
    e = x.cause;
  }
  const stack = err instanceof Error && err.stack ? err.stack.split('\n').slice(1, 9).map((l) => l.trim().replace(/^at /, '')).join(' | ') : undefined;
  return { err: chain[0], err_name: name, err_code: code, cause: chain.length > 1 ? chain.slice(1).join(' <- ') : undefined, stack };
}

/** A short stable tag for something we must not write down (such as a typed user name): the same input gives the same tag. */
export function tag(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 8);
}

// ---- files --------------------------------------------------------------------------------------------------------------

class FileSink {
  private fd: number | null = null;
  private size = 0;
  private buf: string[] = [];
  private pending = 0;
  private retryAt = 0;

  constructor(
    private path: string,
    private maxBytes: number,
    private keep: number,
    private onProblem: (message: string | null) => void,
  ) {}

  write(line: string, urgent: boolean): void {
    this.buf.push(line);
    this.pending += line.length;
    if (urgent || this.pending > 64 * 1024) this.flush();
  }

  flush(): void {
    if (this.buf.length === 0) return;
    const data = Buffer.from(this.buf.join(''), 'utf8');
    this.buf = [];
    this.pending = 0;
    if (Date.now() < this.retryAt) return; // the folder was not writable a moment ago: drop the lines instead of retrying on every line
    try {
      if (this.fd === null) this.open();
      if (this.size > 0 && this.size + data.length > this.maxBytes) {
        this.rotate();
        this.open();
      }
      let off = 0;
      while (off < data.length) off += writeSync(this.fd!, data, off);
      this.size += data.length;
      this.onProblem(null);
    } catch (e) {
      this.closeFd();
      this.retryAt = Date.now() + 30_000;
      this.onProblem(`${this.path}: ${(e as Error).message}`);
    }
  }

  close(): void {
    this.flush();
    this.closeFd();
  }

  private open(): void {
    this.fd = openSync(this.path, 'a', 0o640);
    this.size = fstatSync(this.fd).size;
  }

  private closeFd(): void {
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        /* already closed */
      }
      this.fd = null;
    }
  }

  /** file -> file.1 -> file.2 ... the oldest one is deleted */
  private rotate(): void {
    this.closeFd();
    const oldest = `${this.path}.${this.keep - 1}`;
    if (existsSync(oldest)) unlinkSync(oldest);
    for (let i = this.keep - 2; i >= 1; i--) if (existsSync(`${this.path}.${i}`)) renameSync(`${this.path}.${i}`, `${this.path}.${i + 1}`);
    renameSync(this.path, `${this.path}.1`);
  }
}

// ---- the logger ---------------------------------------------------------------------------------------------------------

export interface LogOptions {
  /** where the files go; undefined -> no files */
  dir?: string;
  level: Level | 'silent';
  /** also print warnings and errors (and the app, jobs and error categories completely) to the container log */
  stdout?: boolean;
  maxBytes?: number;
  /** how many files are kept per category (the current one plus older ones) */
  keep?: number;
  /** receives every line that passes the level filter (used by tests) */
  tap?: (entry: { category: Category; level: Level; line: string }) => void;
}

const NOOP_LOGGER: CategoryLogger = { debug() {}, info() {}, warn() {}, error() {} };
export const silentLogs: Logs = Object.assign(
  Object.fromEntries(CATEGORIES.map((c) => [c, NOOP_LOGGER])) as { [C in Category]: CategoryLogger },
  { dir: null, problem: () => null, flush() {}, close() {} },
);

const ALWAYS_TO_STDOUT: ReadonlySet<Category> = new Set(['app', 'jobs', 'error']);

export function createLogs(opts: LogOptions): Logs {
  if (opts.level === 'silent') return silentLogs;
  const min = RANK[opts.level];
  let problem: string | null = null;
  let complained: string | null = null;
  const onProblem = (message: string | null) => {
    problem = message;
    if (message && message !== complained) {
      complained = message;
      process.stderr.write(`${new Date().toISOString()} WARN  app.log_files_unavailable ${formatValue(message)} (lines still go to the container log)\n`);
    }
    if (!message) complained = null;
  };

  let dir: string | null = null;
  const sinks = new Map<Category, FileSink>();
  if (opts.dir) {
    try {
      mkdirSync(opts.dir, { recursive: true });
      dir = opts.dir;
      for (const c of CATEGORIES) sinks.set(c, new FileSink(join(dir, `${c}.log`), opts.maxBytes ?? 10 * 1024 * 1024, Math.max(2, opts.keep ?? 5), onProblem));
    } catch (e) {
      onProblem(`${opts.dir}: ${(e as Error).message}`);
    }
  }

  const flushAll = () => {
    for (const s of sinks.values()) s.flush();
  };
  let timer: NodeJS.Timeout | undefined;
  let exitHook: (() => void) | undefined;
  if (sinks.size > 0) {
    timer = setInterval(flushAll, 250);
    timer.unref();
    exitHook = flushAll;
    process.on('exit', exitHook);
  }

  const emit = (category: Category, level: Level, event: string, fields: Fields = {}) => {
    if (RANK[level] < min) return;
    const ctx = requestContext.getStore();
    const merged: Fields = ctx ? { req: ctx.req, user: ctx.user, ...fields } : fields;
    const line = formatLine(new Date(), level, `${category}.${event}`, merged);
    opts.tap?.({ category, level, line });
    sinks.get(category)?.write(line, level === 'error');
    if (opts.stdout && (RANK[level] >= RANK.warn || ALWAYS_TO_STDOUT.has(category))) process.stdout.write(line);
  };

  const logs = {
    dir,
    problem: () => problem,
    flush: flushAll,
    close() {
      if (timer) clearInterval(timer);
      if (exitHook) process.off('exit', exitHook);
      for (const s of sinks.values()) s.close();
    },
  } as Record<string, unknown>;
  for (const c of CATEGORIES) {
    logs[c] = {
      debug: (e: string, f?: Fields) => emit(c, 'debug', e, f),
      info: (e: string, f?: Fields) => emit(c, 'info', e, f),
      warn: (e: string, f?: Fields) => emit(c, 'warn', e, f),
      error: (e: string, f?: Fields) => emit(c, 'error', e, f),
    } satisfies CategoryLogger;
  }
  return logs as unknown as Logs;
}
