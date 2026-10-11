/** A curated emoji set (no external emoji library: nothing is fetched from a third party). */
export const EMOJI_GROUPS: Array<{ id: string; label: string; emojis: string[] }> = [
  {
    id: 'smileys',
    label: '😀',
    emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘', '😋', '😛', '😜', '🤪', '🤔', '🤨', '😐', '😑', '😶', '🙄', '😏', '😴', '🤤', '😎', '🤓', '🥳', '😭', '😢', '😤', '😡', '🤯', '😱', '😨', '🥺'],
  },
  {
    id: 'gestures',
    label: '👍',
    emojis: ['👍', '👎', '👌', '✌️', '🤞', '🤝', '👏', '🙌', '🙏', '💪', '👋', '🤙', '👀', '🧠', '🫡', '🫶'],
  },
  {
    id: 'hearts',
    label: '❤️',
    emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '💯', '💥', '✨', '🔥', '⭐', '🌟', '⚡'],
  },
  {
    id: 'fun',
    label: '🎉',
    emojis: ['🎉', '🎊', '🎁', '🏆', '🥇', '👑', '💎', '🪙', '💰', '🚀', '🌈', '☀️', '🌙', '🌹', '🍀', '☕', '🍕', '🍰', '🎵', '🎮'],
  },
  {
    id: 'symbols',
    label: '✅',
    emojis: ['✅', '❌', '⚠️', '❓', '❗', '➕', '➖', '💡', '📌', '📎', '🔒', '🔑'],
  },
];

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '😮', '🙏'];

const KEY = 'kn-recent-emoji';

export function recentEmoji(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((e) => typeof e === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(e: string) {
  try {
    const next = [e, ...recentEmoji().filter((x) => x !== e)].slice(0, 12);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: no recents */
  }
}
