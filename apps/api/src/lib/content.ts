import { tokenize } from '@kenareham/shared';

export const MAX_MESSAGE_CHARS = 4000;

/** Usernames that cannot be registered because @everyone / @here are special mentions. */
export const RESERVED_USERNAMES = new Set(['everyone', 'here']);

const MENTION_RE = /(^|[^\w@.])@([A-Za-z0-9_.]{3,32})(?![\w])/g;

export interface ParsedMentions {
  /** lower-cased usernames, in order of appearance, without duplicates */
  usernames: string[];
  /** @everyone or @here was written */
  everyone: boolean;
}

/** Finds `@username`, `@everyone` and `@here` in a message. Email addresses (a@b.c) are not mentions. */
export function extractMentions(content: string, max = 20): ParsedMentions {
  const usernames: string[] = [];
  let everyone = false;
  for (const m of content.matchAll(MENTION_RE)) {
    const name = m[2].replace(/\.+$/, '').toLowerCase(); // "hi @bob." -> bob
    if (name.length < 3) continue;
    if (RESERVED_USERNAMES.has(name)) everyone = true;
    else if (!usernames.includes(name) && usernames.length < max) usernames.push(name);
  }
  return { usernames, everyone };
}

/** One-line preview used for reply quotes and reports. */
export function snippet(content: string, max = 140): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

/** Words that go into the blind search index (whole words, folded, de-duplicated). */
export function searchWords(content: string, max = 300): string[] {
  return tokenize(content).slice(0, max);
}
