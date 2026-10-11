import { Fragment, useMemo, type ReactNode } from 'react';
import { parseRich, type Token } from './rich';

interface Props {
  content: string;
  /** usernames (lower-case) of people in the server: only these are shown as mentions */
  knownUsers?: Set<string>;
  /** my username (lower-case): my own mentions are emphasised */
  me?: string;
  /** search words to highlight (already folded to lower-case) */
  highlight?: string[];
}

function highlightText(text: string, words: string[] | undefined, key: string): ReactNode {
  if (!words || words.length === 0) return text;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'giu');
  const parts = text.split(re);
  if (parts.length === 1) return text;
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={`${key}-${i}`}>{p}</mark> : <Fragment key={`${key}-${i}`}>{p}</Fragment>));
}

function render(tokens: Token[], props: Props, path: string): ReactNode[] {
  return tokens.map((tok, i) => {
    const key = `${path}.${i}`;
    switch (tok.t) {
      case 'text':
        return <Fragment key={key}>{highlightText(tok.v, props.highlight, key)}</Fragment>;
      case 'bold':
        return <strong key={key}>{render(tok.children, props, key)}</strong>;
      case 'italic':
        return <em key={key}>{render(tok.children, props, key)}</em>;
      case 'strike':
        return <s key={key}>{render(tok.children, props, key)}</s>;
      case 'code':
        return (
          <code key={key} className="inline-code">
            {tok.v}
          </code>
        );
      case 'codeblock':
        return (
          <pre key={key} className="code-block">
            <code>{tok.v}</code>
          </pre>
        );
      case 'link':
        // rel: no referrer, no opener; the link target is chosen by the sender, never trusted
        return (
          <a key={key} href={tok.href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {tok.v}
          </a>
        );
      case 'mention': {
        const lower = tok.name.toLowerCase();
        const special = lower === 'everyone' || lower === 'here';
        if (!special && !props.knownUsers?.has(lower)) return <Fragment key={key}>{tok.v}</Fragment>;
        return (
          <span key={key} className={`mention${lower === props.me || special ? ' me' : ''}`}>
            {tok.v}
          </span>
        );
      }
    }
  });
}

/** Renders message text safely (see rich.ts: plain React elements, never HTML). */
export function RichText(props: Props) {
  const tokens = useMemo(() => parseRich(props.content), [props.content]);
  return <>{render(tokens, props, 'r')}</>;
}
