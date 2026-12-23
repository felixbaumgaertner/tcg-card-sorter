// STUB. Builds src/lib/data/prices.json (EUR per card) from files that are already on this
// computer. It downloads nothing.
//
// Why a stub (checked 2026-12-23):
//  - Cardmarket publishes a daily price file without a key
//    (downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_22.json, game 22 =
//    Riftbound). Whether a program may fetch it could not be confirmed: Cardmarket's terms pages
//    answer automated readers with "403", and nothing on the file server states a licence. The
//    site's robots.txt allows general crawling ("search=yes") but says nothing about this use.
//    Until the owner has read the terms in a browser and decided, this script does not fetch it.
//  - The price file has Cardmarket product numbers, not collector numbers. The only known bridge
//    (card -> Cardmarket product number) is Piltover Archive, whose terms forbid automated
//    collection. So the bridge file has to come from somewhere allowed, or be made by hand.
//
// Until then the app uses src/lib/data/prices.sample.json: made-up numbers, clearly marked.
//
// Use, once both files exist:
//   node scripts/build-prices.mjs --guide price_guide_22.json --map card-to-cardmarket.json
// --map: { "<card id as in cards.json>": <Cardmarket idProduct>, ... }
// NOT RUN against the real price file; the field names ("trend", "trend-foil") are from the
// research notes in docs/concept/phone-reader-research.txt.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 ? process.argv[i + 1] : null;
};
const guideFile = arg('guide');
const mapFile = arg('map');
if (!guideFile || !mapFile) {
	console.log('Stub: nothing built. Read the note at the top of scripts/build-prices.mjs.');
	process.exit(0);
}

const guide = JSON.parse(readFileSync(guideFile, 'utf8'));
const map = JSON.parse(readFileSync(mapFile, 'utf8'));
const byProduct = new Map((guide.priceGuides ?? guide).map((p) => [p.idProduct, p]));
const eur = {};
const foil = {};
let missing = 0;
for (const [cardId, product] of Object.entries(map)) {
	const p = byProduct.get(product);
	if (!p || typeof p.trend !== 'number') {
		missing++;
		continue;
	}
	eur[cardId] = p.trend;
	if (typeof p['trend-foil'] === 'number' && p['trend-foil'] > 0) foil[cardId] = p['trend-foil'];
}
const out = join(dirname(fileURLToPath(import.meta.url)), '../src/lib/data/prices.json');
writeFileSync(out, JSON.stringify({ source: 'Cardmarket price guide, trend, EUR', date: String(guide.createdAt ?? '').slice(0, 10), eur, foil }));
console.log(`wrote ${out}: ${Object.keys(eur).length} prices, ${missing} cards without one`);
