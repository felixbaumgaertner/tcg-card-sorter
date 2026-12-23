// Writes the app's icons (static/icon-192.png, icon-512.png): a card with a code line, drawn here.
//   node scripts/make-icons.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = join(dirname(fileURLToPath(import.meta.url)), '../static');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<rect width="512" height="512" fill="#1f6feb"/>
<rect x="136" y="76" width="240" height="336" rx="22" fill="#f4f6fa"/>
<rect x="160" y="104" width="192" height="150" rx="10" fill="#9cc2ff"/>
<rect x="160" y="276" width="192" height="14" rx="7" fill="#c3ccd9"/>
<rect x="160" y="304" width="150" height="14" rx="7" fill="#c3ccd9"/>
<rect x="156" y="362" width="112" height="30" rx="6" fill="none" stroke="#2da44e" stroke-width="8"/>
<rect x="166" y="372" width="70" height="10" rx="5" fill="#1a2a4a"/>
<path d="M176 450 h160" stroke="#f4f6fa" stroke-width="14" stroke-linecap="round"/>
</svg>`;
for (const size of [192, 512]) await sharp(Buffer.from(svg)).resize(size, size).png().toFile(join(dir, `icon-${size}.png`));
console.log('wrote icon-192.png and icon-512.png');
