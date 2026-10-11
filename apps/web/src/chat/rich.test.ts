import { describe, expect, it } from 'vitest';
import { parseRich, plainText, safeHref, type Token } from './rich';

const kinds = (tokens: Token[]) => tokens.map((t) => t.t);

describe('safeHref', () => {
  it('accepts only absolute http(s) URLs', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHref('http://localhost:3000')).toBe('http://localhost:3000/');
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'vbscript:x', 'file:///etc/passwd', '//evil.com', 'example.com', '']) {
      expect(safeHref(bad), bad).toBeNull();
    }
  });
});

describe('parseRich', () => {
  it('leaves plain text alone', () => {
    expect(parseRich('hello world')).toEqual([{ t: 'text', v: 'hello world' }]);
    expect(parseRich('')).toEqual([]);
  });

  it('formats bold, italic, strike and code', () => {
    expect(parseRich('a **bold** b')).toEqual([{ t: 'text', v: 'a ' }, { t: 'bold', children: [{ t: 'text', v: 'bold' }] }, { t: 'text', v: ' b' }]);
    expect(kinds(parseRich('*it* and _it2_ and ~~gone~~'))).toEqual(['italic', 'text', 'italic', 'text', 'strike']);
    expect(parseRich('use `npm i` now')[1]).toEqual({ t: 'code', v: 'npm i' });
  });

  it('does not format inside code and does not treat stray markers as formatting', () => {
    expect(parseRich('`**not bold**`')).toEqual([{ t: 'code', v: '**not bold**' }]);
    expect(parseRich('2 * 3 * 4')).toEqual([{ t: 'text', v: '2 * 3 * 4' }]);
    expect(parseRich('snake_case_name stays')).toEqual([{ t: 'text', v: 'snake_case_name stays' }]);
    expect(parseRich('**unclosed')).toEqual([{ t: 'text', v: '**unclosed' }]);
  });

  it('supports fenced code blocks (kept verbatim)', () => {
    const t = parseRich('before\n```js\nconst a = **1**;\n```\nafter');
    expect(t.map((x) => x.t)).toEqual(['text', 'codeblock', 'text']);
    expect(t[1]).toEqual({ t: 'codeblock', v: 'const a = **1**;' });
  });

  it('turns http(s) URLs into links without the trailing punctuation', () => {
    expect(parseRich('see https://example.com/page.')).toEqual([
      { t: 'text', v: 'see ' },
      { t: 'link', href: 'https://example.com/page', v: 'https://example.com/page' },
      { t: 'text', v: '.' },
    ]);
    expect(parseRich('(https://en.wikipedia.org/wiki/Gold_(color))')[1]).toMatchObject({ t: 'link', v: 'https://en.wikipedia.org/wiki/Gold_(color)' });
  });

  it('never creates links for dangerous schemes', () => {
    for (const s of ['javascript:alert(1)', 'data:text/html;base64,AAAA', '<a href="javascript:x">x</a>', '[x](javascript:alert(1))']) {
      expect(parseRich(s).some((t) => t.t === 'link'), s).toBe(false);
    }
  });

  it('keeps HTML as text (React escapes it)', () => {
    const t = parseRich('<img src=x onerror=alert(1)> <script>alert(2)</script>');
    expect(t).toEqual([{ t: 'text', v: '<img src=x onerror=alert(1)> <script>alert(2)</script>' }]);
  });

  it('finds @mentions but not e-mail addresses', () => {
    expect(parseRich('hi @bob, ok?')).toEqual([{ t: 'text', v: 'hi ' }, { t: 'mention', name: 'bob', v: '@bob' }, { t: 'text', v: ', ok?' }]);
    expect(kinds(parseRich('mail me@bob.com'))).toEqual(['text']);
    expect(parseRich('@everyone')[0]).toEqual({ t: 'mention', name: 'everyone', v: '@everyone' });
  });

  it('handles Persian text, mixed direction and emoji', () => {
    const t = parseRich('سلام **دنیا** 🌟 و @maya');
    expect(kinds(t)).toEqual(['text', 'bold', 'text', 'mention']);
  });

  it('nests formatting sensibly and survives hostile input without hanging', () => {
    expect(parseRich('**bold and *italic* inside**')[0]).toMatchObject({ t: 'bold' });
    const nasty = '*'.repeat(5000) + '_'.repeat(5000) + '`'.repeat(5000) + '@'.repeat(5000);
    const started = Date.now();
    parseRich(nasty);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('plainText drops the markers', () => {
    expect(plainText(parseRich('**hi** `x` https://a.bc @bob'))).toBe('hi x https://a.bc @bob');
  });
});
