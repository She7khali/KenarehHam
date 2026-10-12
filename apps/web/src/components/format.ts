/** 1536 -> "1.5 kB". Sizes in the interface use powers of 1000, like disks and file managers do. */
export function fmtBytes(b: number | null | undefined): string {
  if (b === null || b === undefined) return '—';
  if (b >= 1e12) return `${(b / 1e12).toFixed(1)} TB`;
  if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  if (b >= 1e3) return `${Math.round(b / 1e3)} kB`;
  return `${b} B`;
}

/** 12345 -> "12,345" in the current language. */
export const fmtNumber = (n: number, lang: string) => new Intl.NumberFormat(lang === 'fa' ? 'fa-IR' : 'en-GB').format(n);
