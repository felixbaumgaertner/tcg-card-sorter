// Adds hand-typed printings to src/lib/data/cards.json.
//
//   node scripts/merge-cards.mjs                     which sets the list has, how many cards each
//   node scripts/merge-cards.mjs new.csv             checks the file and says what would change
//   node scripts/merge-cards.mjs new.csv --write     checks, then writes cards.json
//   node scripts/merge-cards.mjs new.csv --write --replace    lines for cards already there overwrite them
//
// The CSV's columns are described at the top of scripts/card-merge.mjs; an example is
// scripts/new-cards.example.csv. Nothing is fetched from anywhere. After writing, run
// `npm test` (the reader's tests use the list) and build the app again.
// Note: `npm run cards` rebuilds the list from the two web sources and would drop hand-typed
// cards those sources do not have yet. Keep the CSV and merge it again afterwards.
import { readFile, writeFile } from 'node:fs/promises';
import { countBySet, mergeCards } from './card-merge.mjs';

const OUT = new URL('../src/lib/data/cards.json', import.meta.url);
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const list = JSON.parse(await readFile(OUT, 'utf8'));

const show = (l) => {
	for (const s of countBySet(l)) console.log(`  ${s.id.padEnd(4)} ${String(s.cards).padStart(4)}  ${s.published}  ${s.name}`);
	console.log(`  ${l.cards.length} printings in ${l.sets.length} sets`);
};

if (!file) {
	console.log('The card list now:');
	show(list);
	console.log('\nTo add cards: node scripts/merge-cards.mjs <file.csv> [--write] [--replace]');
	process.exit(0);
}

const out = mergeCards(list, await readFile(file, 'utf8'), { replace: args.includes('--replace') });
for (const w of out.warnings) console.log(`warning: ${w}`);
for (const e of out.errors) console.log(`ERROR: ${e}`);
if (out.errors.length) {
	console.log(`\n${out.errors.length} error(s): nothing was written.`);
	process.exit(1);
}
console.log(`${out.added.length} new, ${out.replaced.length} overwritten${out.newSets.length ? `, new set(s): ${out.newSets.join(', ')}` : ''}.`);
show(out.list);
if (args.includes('--write')) {
	await writeFile(OUT, JSON.stringify(out.list, null, '\t') + '\n');
	console.log('\nWritten to src/lib/data/cards.json. Now run: npm test');
} else console.log('\nNothing written yet. Add --write to write it.');
