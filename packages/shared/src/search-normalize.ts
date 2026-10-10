/**
 * Normalization applied to text before it is tokenized for the blind search index,
 * and to the user's query. Must be identical on both sides.
 */
export function normalizeForSearch(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[يى]/g, 'ی') // Arabic yeh / alef maksura -> Persian yeh
    .replace(/ك/g, 'ک') // Arabic kaf -> Persian kaf
    .replace(/[ً-ٰٟـ]/g, '') // harakat + tatweel
    .replace(/[‌‍]/g, '') // ZWNJ / ZWJ
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)) // Persian digits
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // Arabic-Indic digits
    .toLowerCase();
}

export function tokenize(input: string): string[] {
  const out = new Set<string>();
  for (const t of normalizeForSearch(input).split(/[^\p{L}\p{N}]+/u)) {
    if (t.length >= 2) out.add(t);
  }
  return [...out];
}
