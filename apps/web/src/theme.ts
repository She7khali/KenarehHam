export type Theme = 'dark' | 'light';

const KEY = 'kn-theme';

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: ignore */
  }
}

export function getTheme(): Theme {
  const saved = safeGet(KEY);
  if (saved === 'dark' || saved === 'light') return saved;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** colour of the browser's address bar / the installed app's title bar */
const BAR: Record<Theme, string> = { dark: '#0a0a0c', light: '#faf6ea' };

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[t]);
  safeSet(KEY, t);
}
