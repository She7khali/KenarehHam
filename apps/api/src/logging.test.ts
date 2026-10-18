import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CATEGORIES, createLogs, errFields, formatLine, requestContext, tag } from './logging';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'kn-logs-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const T = new Date('2026-10-18T10:15:03.123Z');

describe('line format', () => {
  it('writes time, level, event and key=value fields', () => {
    expect(formatLine(T, 'warn', 'auth.login_failed', { reason: 'wrong_password', ip: '203.0.113.9' })).toBe(
      '2026-10-18T10:15:03.123Z WARN  auth.login_failed reason=wrong_password ip=203.0.113.9\n',
    );
  });

  it('quotes values with spaces, keeps one event on one line, and leaves out empty fields', () => {
    const line = formatLine(T, 'info', 'x.y', { a: 'two words', b: 'line1\nline2', c: undefined, d: null, e: 0, f: false, g: '' });
    expect(line.trimEnd().split('\n')).toHaveLength(1);
    expect(line).toContain('a="two words"');
    expect(line).toContain('b="line1\\nline2"');
    expect(line).toContain(' e=0 f=false g=""');
    expect(line).not.toContain('c=');
    expect(line).not.toContain('d=');
  });

  it('keeps Persian text readable', () => {
    expect(formatLine(T, 'info', 'x.y', { name: 'علی' })).toContain('name="علی"');
  });

  it('never prints values under secret-looking names, and masks long token-like strings', () => {
    const line = formatLine(T, 'info', 'x.y', {
      password: 'hunter2hunter2',
      token: 'abc',
      cookie: 'kn_session=1',
      Authorization: 'Bearer x',
      apiKey: 'k',
      note: `see ${'A1b2C3d4'.repeat(6)} for details`,
      nested: { sessionId: 'zzz', fine: 1 },
    });
    expect(line).not.toContain('hunter2');
    expect(line).not.toContain('kn_session=1');
    expect(line).not.toContain('Bearer');
    expect(line).not.toContain('A1b2C3d4');
    expect(line).not.toContain('zzz');
    expect(line).toContain('password=[redacted]');
    expect(line).toContain('[token]');
    expect(line).toContain('fine');
  });

  it('truncates very long values', () => {
    const line = formatLine(T, 'info', 'x.y', { big: 'x '.repeat(1000) });
    expect(line.length).toBeLessThan(600);
  });

  it('ignores field names that are not plain words (no way to inject a fake field)', () => {
    const line = formatLine(T, 'info', 'x.y', { 'a b=c': 'evil', ok: 1 });
    expect(line).not.toContain('evil');
    expect(line).toContain('ok=1');
  });
});

describe('errFields', () => {
  it('gives the message, the chain of causes and a short stack', () => {
    const inner = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    const outer = new Error('query failed', { cause: inner });
    const f = errFields(outer);
    expect(f.err).toBe('query failed');
    expect(f.cause).toBe('connection refused [ECONNREFUSED]');
    expect(String(f.stack)).toContain('logging.test.ts');
    expect(String(f.stack).split(' | ').length).toBeLessThanOrEqual(8);
  });

  it('copes with things that are not errors', () => {
    expect(errFields('plain text').err).toBe('plain text');
    expect(errFields(undefined).err).toBeUndefined();
  });
});

describe('tag', () => {
  it('is stable, short and does not contain the input', () => {
    expect(tag('alice')).toBe(tag('alice'));
    expect(tag('alice')).not.toBe(tag('bob'));
    expect(tag('alice')).toHaveLength(8);
    expect(tag('alice')).not.toContain('alice');
  });
});

describe('files', () => {
  it('writes every kind of event to its own file', () => {
    const dir = tmp();
    const logs = createLogs({ dir, level: 'info' });
    logs.auth.info('login_ok', { user: 'u1' });
    logs.security.warn('rate_limited', { ip: '1.2.3.4' });
    logs.error.error('unhandled', { err: 'boom' });
    logs.voice.info('join', { room: 'voice:1' });
    logs.close();
    const read = (c: string) => readFileSync(join(dir, `${c}.log`), 'utf8');
    expect(read('auth')).toContain('auth.login_ok user=u1');
    expect(read('security')).toContain('security.rate_limited ip=1.2.3.4');
    expect(read('error')).toContain('error.unhandled err=boom');
    expect(read('voice')).toContain('voice.join');
    // nothing leaks into the others
    expect(read('auth')).not.toContain('rate_limited');
    expect(existsSync(join(dir, 'http.log'))).toBe(false);
    expect(readdirSync(dir).every((f) => CATEGORIES.some((c) => f.startsWith(`${c}.log`)))).toBe(true);
  });

  it('adds the request id and the person to every line written while a request is handled', () => {
    const dir = tmp();
    const logs = createLogs({ dir, level: 'info' });
    requestContext.run({ req: 'abcd1234', user: 'u9' }, () => logs.files.info('stored', { size: 5 }));
    requestContext.run({ req: 'ffff0000' }, () => logs.files.info('stored', {}));
    logs.close();
    const text = readFileSync(join(dir, 'files.log'), 'utf8');
    expect(text).toContain('files.stored req=abcd1234 user=u9 size=5');
    expect(text).toContain('files.stored req=ffff0000\n');
  });

  it('respects the level', () => {
    const dir = tmp();
    const logs = createLogs({ dir, level: 'warn' });
    logs.app.info('quiet');
    logs.app.debug('quiet');
    logs.app.warn('loud');
    logs.close();
    const text = readFileSync(join(dir, 'app.log'), 'utf8');
    expect(text).toContain('app.loud');
    expect(text).not.toContain('quiet');
  });

  it('rotates by size and keeps a fixed number of files', () => {
    const dir = tmp();
    const logs = createLogs({ dir, level: 'info', maxBytes: 2000, keep: 3 });
    for (let i = 0; i < 200; i++) {
      logs.http.info('request', { n: i, pad: 'x'.repeat(40) });
      logs.flush();
    }
    logs.close();
    const files = readdirSync(dir).filter((f) => f.startsWith('http.log')).sort();
    expect(files).toEqual(['http.log', 'http.log.1', 'http.log.2']);
    const newest = readFileSync(join(dir, 'http.log'), 'utf8');
    expect(newest).toContain('n=199');
    // the oldest lines are gone, the files stay small
    expect(readFileSync(join(dir, 'http.log.2'), 'utf8')).not.toContain(' n=0 ');
    for (const f of files) expect(readFileSync(join(dir, f)).length).toBeLessThan(2500);
  });

  it('appends to an existing file after a restart', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'app.log'), 'old line\n');
    const logs = createLogs({ dir, level: 'info' });
    logs.app.info('new');
    logs.close();
    const text = readFileSync(join(dir, 'app.log'), 'utf8');
    expect(text.startsWith('old line\n')).toBe(true);
    expect(text).toContain('app.new');
  });

  it('never throws when the folder cannot be used, and says so', () => {
    const dir = tmp();
    const blocker = join(dir, 'a-file');
    writeFileSync(blocker, 'x');
    const logs = createLogs({ dir: join(blocker, 'logs'), level: 'info' });
    expect(logs.dir).toBeNull();
    expect(logs.problem()).toBeTruthy();
    expect(() => {
      logs.app.error('still fine', { a: 1 });
      logs.flush();
      logs.close();
    }).not.toThrow();
  });

  it('is silent when switched off', () => {
    const dir = tmp();
    const logs = createLogs({ dir, level: 'silent' });
    logs.error.error('nothing');
    logs.close();
    expect(readdirSync(dir)).toEqual([]);
  });
});
