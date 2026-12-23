// Writes the dock's paper template: PDF and PNG, true size on A4.
//   node scripts/make-template.mjs
// Files: static/dock-template.pdf and .png (linked from the dock page), and a copy of both in
// docs/concept/.
import { copyFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { templatePdf, templateSvg } from '../src/lib/reader/template.ts';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const pdf = join(app, 'static/dock-template.pdf');
const png = join(app, 'static/dock-template.png');
writeFileSync(pdf, templatePdf(), 'latin1');
// 300 dots per inch; the PNG carries that number, so "print at actual size" comes out right.
await sharp(Buffer.from(templateSvg()), { density: 300 }).resize(2480, 3508).png({ palette: true }).withMetadata({ density: 300 }).toFile(png);
for (const file of [pdf, png]) copyFileSync(file, join(app, '../docs/concept', file.split('/').pop()));
const meta = await sharp(png).metadata();
console.log(`wrote ${pdf}\nwrote ${png} (${meta.width} x ${meta.height} px at ${meta.density} dpi)`);
