// Draws the Kenareham app icons (gold "K" in a ring on black) and writes them to apps/web/public.
// Run after changing the artwork:  node scripts/make-icons.mjs   (uses sharp from apps/api)
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sharp = createRequire(join(root, 'apps/api/package.json'))('sharp');
const out = join(root, 'apps/web/public');
mkdirSync(out, { recursive: true });

const GOLD = '<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f8e397"/><stop offset="0.5" stop-color="#d4af37"/><stop offset="1" stop-color="#a67c00"/></linearGradient>';
const K = 'M196 148H232V240L326 148H374L270 248L382 364H334L232 258V364H196Z';

/** rounded: the normal icon; maskable: full bleed (the OS applies its own shape) */
const icon = (rounded) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs>${GOLD}</defs>
<rect width="512" height="512" ${rounded ? 'rx="112"' : ''} fill="#0c0c10"/>
<circle cx="256" cy="256" r="176" fill="none" stroke="url(#g)" stroke-width="14"/>
<path d="${K}" fill="url(#g)"/></svg>`;

/** notification badge: a white silhouette on transparent (Android tints it) */
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><path d="${K}" fill="#fff" transform="translate(-0 0)"/></svg>`;

writeFileSync(join(out, 'icon.svg'), icon(true));
const png = async (svg, size, name) => sharp(Buffer.from(svg), { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toFile(join(out, name));
await png(icon(true), 192, 'icon-192.png');
await png(icon(true), 512, 'icon-512.png');
await png(icon(false), 512, 'icon-maskable-512.png');
await png(icon(false), 180, 'apple-touch-icon.png');
await png(badge, 96, 'badge-96.png');
console.log('icons written to', out);
