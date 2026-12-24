// Re-writes wrong.txt from results.json with a closer look at which guard should have caught
// each wrong read. Run: node scripts/sweep/run.mjs report
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cards, lookalikeCards } from '../../src/lib/cards';
import { nameWitness, plain, STRICT_CHAR } from '../../src/lib/reader/name';

interface LookRec {
	variant: 0 | 1;
	text: string | null;
	raw: string | null;
	conf: number;
	weakest: number;
	card: string | null;
	why: string | null;
}
interface Wrong {
	trial: number;
	truth: string;
	named: string;
	wrongWithStrict: boolean;
	wrongWithoutStrict: boolean;
	condition: string;
	params: Record<string, unknown>;
	looks: LookRec[];
	name: { verdict: string | null; line: string | null; lines: string[] };
	strictWhy: string | null;
}
const SUFFIX = / (Alternate Art|Overnumbered|Signature|Metal|Showcase|Promo)$/;
const base = (n: string) => plain(n.replace(SUFFIX, '').replace(SUFFIX, ''));

export function analyse(w: Wrong): { cls: string; text: string } {
	const truth = cards.find((c) => c.id === w.truth.split(' ')[0])!;
	const named = cards.find((c) => c.id === w.named.split(' ')[0])!;
	const twin = lookalikeCards(truth).includes(named);
	const sameName = base(truth.name) === base(named.name);
	const agreeing = w.looks.filter((l) => l.card === named.id);
	const last = agreeing[agreeing.length - 1];
	const weakest = last?.weakest ?? 1;
	const forTruth = nameWitness(w.name.lines, truth, cards);
	const longest = Math.max(0, ...w.name.lines.map((l) => plain(l).length));
	const facts = [
		twin ? 'the pair is in the look-alike table' : 'the pair is NOT in the look-alike table',
		sameName ? 'both have the same printed name' : 'the names differ',
		`name band verdict for the named card: ${w.name.verdict ?? 'not run'}`,
		`the same lines for the true card: ${forTruth.verdict}${forTruth.line ? ` ("${forTruth.line}")` : ''}`,
		`weakest character of the deciding look ${weakest.toFixed(2)} (Strict acts below ${STRICT_CHAR})`,
		`agreeing looks: line ${Math.min(...agreeing.map((l) => l.conf)).toFixed(2)}, character ${Math.min(...agreeing.map((l) => l.weakest)).toFixed(2)} (limits 0.8 / 0.3)`
	];
	let cls: string;
	let should: string;
	if (sameName) {
		cls = 'same-name twin';
		should = twin
			? `the name check cannot tell same-name twins apart and confirms the named card, which switches Strict off; only a rule "a same-name look-alike needs every character certain" (or an art / variant-mark check) would catch it${weakest >= STRICT_CHAR ? ', and here even that fails: every character was read with at least 0.9' : ` (weakest ${weakest.toFixed(2)} < 0.9: that rule would have caught it)`}`
			: 'look-alike table (add the pair) and a same-name rule';
	} else if (w.name.verdict === 'confirmed') {
		cls = 'name confirmed another card';
		should = `name check: line "${w.name.line}" confirmed "${named.name}" (matching too loose)`;
	} else if (forTruth.verdict === 'confirmed') {
		cls = 'name read but too short to contradict';
		should = `name check: "${forTruth.line}" is the start of the true name "${truth.name}" but too short or too partial to speak against the named card (contradiction needs 6+ letters covering the other name's first words); a rule "a line that confirms a look-alike's name rejects" would catch it`;
	} else if (longest < 4) {
		cls = 'name not read';
		should = 'name band gave nothing usable (foil glare / blur): only Strict could act';
	} else {
		cls = 'name not recognised';
		should = 'name band lines matched neither name: only Strict could act';
	}
	if (w.wrongWithStrict) {
		const why = !twin ? 'the pair is not in the look-alike table' : w.name.verdict === 'confirmed' ? 'the name was confirmed' : weakest >= STRICT_CHAR ? `every character was read with at least ${STRICT_CHAR}` : 'unknown';
		should += `. Strict did not act because ${why}`;
	} else should += '. Strict rejected it (wrong only with Strict off)';
	return { cls, text: `${should}. [${facts.join('; ')}]` };
}

export async function main(opt: { out: string }) {
	const res = JSON.parse(readFileSync(join(opt.out, 'results.json'), 'utf8'));
	const wrongs: Wrong[] = res.wrong;
	const out: string[] = [];
	const classes: Record<string, { on: number; off: number }> = {};
	wrongs.forEach((w, k) => {
		const a = analyse(w);
		classes[a.cls] ??= { on: 0, off: 0 };
		if (w.wrongWithStrict) classes[a.cls].on++;
		if (w.wrongWithoutStrict) classes[a.cls].off++;
		out.push(
			[
				`#${k + 1} trial ${w.trial}: ${w.truth} NAMED AS ${w.named}; WRONG with Strict: ${w.wrongWithStrict ? 'YES' : 'no (Strict rejected it)'}; without Strict: ${w.wrongWithoutStrict ? 'YES' : 'no'}`,
				`  condition: ${w.condition}; ${JSON.stringify(w.params)}`,
				...w.looks.map((l, i) => `  look ${i + 1} (cut ${l.variant}): "${l.text}" -> ${l.raw ?? '-'}, line ${l.conf}, weakest character ${l.weakest}${l.card ? `, TAKEN as ${l.card}` : l.why ? `, refused: ${l.why}` : ''}`),
				`  name band: ${w.name.lines.map((s) => `"${s}"`).join(', ') || '(nothing read)'} -> ${w.name.verdict ?? 'not run'}`,
				`  strict: ${w.strictWhy ?? 'passed'}`,
				`  kind: ${a.cls}`,
				`  should have caught it: ${a.text}`
			].join('\n')
		);
	});
	const summary = Object.entries(classes).map(([c, v]) => `  ${c}: ${v.on} wrong with Strict, ${v.off} without`);
	const prev = readFileSync(join(opt.out, 'wrong.txt'), 'utf8');
	const caught = prev.slice(prev.indexOf('--- caught misreads'));
	writeFileSync(
		join(opt.out, 'wrong.txt'),
		`${wrongs.length} cards named as another real card with Strict on or off (${wrongs.filter((w) => w.wrongWithStrict).length} with Strict on, ${wrongs.filter((w) => w.wrongWithoutStrict).length} with Strict off), out of ${res.done}.\nBy kind:\n${summary.join('\n')}\n\n${out.join('\n\n')}\n\n${caught.startsWith('---') ? caught : ''}`
	);
	console.log(summary.join('\n'));
}
