/**
 * Tiny, safe message formatter. It turns text into a list of tokens; React renders each token as an element,
 * so message text is never interpreted as HTML (no dangerouslySetInnerHTML anywhere).
 *
 * Supported: ```code blocks```, `inline code`, **bold**, *italic* / _italic_, ~~strike~~, http(s) links, @mentions.
 * Anything unmatched stays plain text.
 */
export type Token =
  | { t: 'text'; v: string }
  | { t: 'bold'; children: Token[] }
  | { t: 'italic'; children: Token[] }
  | { t: 'strike'; children: Token[] }
  | { t: 'code'; v: string }
  | { t: 'codeblock'; v: string }
  | { t: 'link'; href: string; v: string }
  | { t: 'mention'; name: string; v: string };

const URL_RE = /^https?:\/\/[^\s<>"'`]+/i;

/** Only absolute http(s) URLs become links. */
export function safeHref(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Trailing punctuation that belongs to the sentence, not to the URL. */
function trimUrl(url: string): string {
  let u = url;
  while (/[.,;:!?)\]}»”’]$/.test(u)) {
    // keep a closing bracket when the URL itself contains its opening partner
    if (u.endsWith(')') && (u.match(/\(/g)?.length ?? 0) >= (u.match(/\)/g)?.length ?? 0)) break;
    u = u.slice(0, -1);
  }
  return u;
}

function parseInline(src: string): Token[] {
  const out: Token[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const prev = i === 0 ? '' : src[i - 1];
    let m: RegExpExecArray | null;

    if (rest[0] === '`' && (m = /^`([^`\n]+)`/.exec(rest))) {
      flush();
      out.push({ t: 'code', v: m[1] });
      i += m[0].length;
    } else if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest))) {
      flush();
      out.push({ t: 'bold', children: parseInline(m[1]) });
      i += m[0].length;
    } else if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
      flush();
      out.push({ t: 'strike', children: parseInline(m[1]) });
      i += m[0].length;
    } else if ((rest[0] === '*' || (rest[0] === '_' && !/\w/.test(prev))) && (m = new RegExp(`^\\${rest[0]}(?=\\S)([^\\n]*?\\S)\\${rest[0]}(?!\\w)`).exec(rest))) {
      flush();
      out.push({ t: 'italic', children: parseInline(m[1]) });
      i += m[0].length;
    } else if (/^https?:\/\//i.test(rest) && !/\w/.test(prev) && (m = URL_RE.exec(rest))) {
      const url = trimUrl(m[0]);
      const href = safeHref(url);
      if (href) {
        flush();
        out.push({ t: 'link', href, v: url });
        i += url.length;
      } else {
        text += rest[0];
        i++;
      }
    } else if (rest[0] === '@' && !/[\w@.]/.test(prev) && (m = /^@([A-Za-z0-9_.]{3,32})(?![\w])/.exec(rest))) {
      const name = m[1].replace(/\.+$/, '');
      flush();
      out.push({ t: 'mention', name, v: `@${name}` });
      i += name.length + 1;
    } else {
      text += rest[0];
      i++;
    }
  }
  flush();
  return out;
}

export function parseRich(src: string): Token[] {
  const out: Token[] = [];
  const re = /```(?:[a-zA-Z0-9_+-]*\n)?([\s\S]*?)```/g;
  let last = 0;
  for (const m of src.matchAll(re)) {
    if (m.index! > last) out.push(...parseInline(src.slice(last, m.index)));
    out.push({ t: 'codeblock', v: m[1].replace(/\n$/, '') });
    last = m.index! + m[0].length;
  }
  if (last < src.length) out.push(...parseInline(src.slice(last)));
  return out;
}

/** Plain text of a message with the formatting characters removed (used for search snippets and previews). */
export function plainText(tokens: Token[]): string {
  return tokens
    .map((t) => {
      switch (t.t) {
        case 'text':
        case 'code':
        case 'codeblock':
        case 'link':
        case 'mention':
          return t.v;
        default:
          return plainText(t.children);
      }
    })
    .join('');
}
