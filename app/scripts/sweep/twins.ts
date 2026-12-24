// The twin rule, measured on rendered cards (not photos): printings that differ only by the mark
// after the number ("039" / "039a", "302" / "302*"), under the conditions in which the main sweep
// lost the mark (blur 2, glare 3, jpeg 3) and clean. Each card goes through the app's decision as
// the run page makes it, once as before the rule and once with it, for both cases of the plan:
// twins in the same drawer, twins in different drawers.
//   cd app && UV_THREADPOOL_SIZE=1 nice -n 10 node scripts/sweep/run.mjs twins [cards] [first]
// Writes twins.txt and twins.json next to this file.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardByPrint, cards, familyMarks, lookalikeCards, twinCards, variantMark, type Card } from '../../src/lib/cards';
import { codeSpan } from '../../src/lib/code';
import { defaultDock, readDock, readNameZone, type DockSettings, type Turn } from '../../src/lib/reader/dock';
import type { MarkLook } from '../../src/lib/reader/mark';
import { nameWitness, secondOpinion, STRICT_CHAR, twinOpinion, type NameWitness } from '../../src/lib/reader/name';
import type { Picture } from '../../src/lib/reader/reader';
import { agreeingLook, type Look } from '../../src/lib/run/session';
import { condText, draw, known, loadModels, printed, rng, shot, zero, type Cond } from './sweep';

const CONDS: { label: string; cond: Cond }[] = [
	{ label: 'blur 2', cond: { res: 10, s: { ...zero(), blur: 2 } } },
	{ label: 'glare 3', cond: { res: 10, s: { ...zero(), glare: 3 } } },
	{ label: 'jpeg 3', cond: { res: 10, s: { ...zero(), jpeg: 3 } } },
	{ label: 'blur 2', cond: { res: 10, s: { ...zero(), blur: 2 } } },
	{ label: 'clean', cond: { res: 10, s: zero() } },
	{ label: 'blur 1 + jpeg 2 at 8 px/mm', cond: { res: 8, s: { ...zero(), blur: 1, jpeg: 2 } } }
];

type Outcome = 'right' | 'unread' | 'wrong' | 'oneOf';
interface Row {
	n: number;
	before: Record<Outcome, number>;
	same: Record<Outcome, number>;
	differ: Record<Outcome, number>;
	markRight: number;
	markWrong: number;
	markUnknown: number;
	ms: number;
}
const counts = (): Record<Outcome, number> => ({ right: 0, unread: 0, wrong: 0, oneOf: 0 });
const newRow = (): Row => ({ n: 0, before: counts(), same: counts(), differ: counts(), markRight: 0, markWrong: 0, markUnknown: 0, ms: 0 });

/** The rule as it was before: a confirmed name switches Strict off. */
function oldOpinion(card: Card, weakest: number, witness: NameWitness | null): string | null {
	if (witness?.verdict === 'contradicted') return 'name against';
	if (witness?.verdict === 'confirmed' || weakest >= STRICT_CHAR) return null;
	return lookalikeCards(card).length ? 'strict' : null;
}

export async function main(opt: { cards: number; first: number; out: string }) {
	const start = Date.now();
	const models = await loadModels();
	const family = cards.filter((c) => twinCards(c).length && cardByPrint(...(Object.values(codeSpan(printed(c).text)!.code).slice(0, 3) as [string, string, string | null])) === c);
	const R = rng(20261225);
	const order = [...family];
	for (let i = order.length - 1; i > 0; i--) {
		const j = Math.floor(R() * (i + 1));
		[order[i], order[j]] = [order[j], order[i]];
	}
	const rows = new Map<string, Row>();
	const rowOf = (k: string) => rows.get(k) ?? (rows.set(k, newRow()), rows.get(k)!);
	const detail: string[] = [];
	const measures: { id: string; mark: string; cond: string; look: MarkLook }[] = [];
	const settings: DockSettings = { ...defaultDock, fallback: false, known, markCheck: (code) => {
			const c = cardByPrint(code.set, code.number, code.total);
			return c ? familyMarks(c) : null;
		}
	};
	let done = 0;
	for (let i = opt.first; i < opt.first + opt.cards; i++) {
		const card = order[i % order.length];
		const { label, cond } = CONDS[i % CONDS.length];
		const r = rng(7000003 * (i + 1));
		const t0 = performance.now();
		const d = await draw(card, cond, r);
		let n = 0;
		let lastRead: { pic: Picture; turn: Turn | null; weakest: number } | null = null;
		const marks: MarkLook[] = [];
		const texts: string[] = [];
		const once = async (): Promise<Look> => {
			const k = n++;
			const pic = await shot(d, cond, i * 31 + k);
			const raw = await readDock(pic, d.dock, models, { ...settings, variant: (k % 2 ? 1 : 0) as 0 | 1 });
			const c = raw.code ? (cardByPrint(raw.code.set, raw.code.number, raw.code.total) ?? null) : null;
			if (c) lastRead = { pic, turn: raw.turn, weakest: raw.weakest };
			if (raw.mark) {
				marks.push(raw.mark);
				measures.push({ id: card.id, mark: variantMark(card), cond: label, look: raw.mark });
			}
			texts.push(`${raw.code?.id ?? '-'}${raw.mark ? ` [${raw.mark.verdict}: ${raw.mark.why}]` : ''}`);
			return { code: raw.code?.id ?? null, card: c, faults: [], ms: raw.ms, mark: raw.mark?.verdict, markNote: raw.mark?.why };
		};
		const look = await agreeingLook(once, 8);
		const lr = lastRead as { pic: Picture; turn: Turn | null; weakest: number } | null;
		let witness: NameWitness | null = null;
		const out = { before: 'unread' as Outcome, same: 'unread' as Outcome, differ: 'unread' as Outcome };
		if (look.card && lr) {
			if (lr.turn !== null) witness = nameWitness((await readNameZone(lr.pic, d.dock, models, settings, lr.turn)).lines.map((l) => l.text), look.card, cards);
			const judge = (id: string): Outcome => (id === card.id ? 'right' : 'wrong');
			if (!oldOpinion(look.card, lr.weakest, witness)) out.before = judge(look.card.id);
			if (!secondOpinion(look.card, lr.weakest, witness, { strict: true })) {
				for (const sameDrawer of [true, false]) {
					const twin = twinOpinion(look.card, { sameDrawer, mark: look.mark ?? null, note: look.markNote });
					const verdict: Outcome = twin.refuse ? 'unread' : twin.oneOf ? (twin.oneOf.includes(card) ? 'oneOf' : 'wrong') : judge(look.card.id);
					out[sameDrawer ? 'same' : 'differ'] = verdict;
				}
			}
		}
		const truth = variantMark(card) ? 'present' : 'absent';
		for (const key of ['ALL', label, `cards ${variantMark(card) ? `with "${variantMark(card)}"` : 'without a mark'}`]) {
			const row = rowOf(key);
			row.n++;
			row.before[out.before]++;
			row.same[out.same]++;
			row.differ[out.differ]++;
			for (const m of marks) {
				if (m.verdict === 'unknown') row.markUnknown++;
				else if (m.verdict === truth) row.markRight++;
				else row.markWrong++;
			}
			row.ms += performance.now() - t0;
		}
		if (out.before === 'wrong' || out.same === 'wrong' || out.differ === 'wrong' || marks.some((m) => m.verdict !== 'unknown' && m.verdict !== truth))
			detail.push(`trial ${i}: ${card.id} under ${label} (${condText(cond)}): read as ${look.card?.id ?? '-'}; before ${out.before}, same drawer ${out.same}, different drawers ${out.differ}; looks: ${texts.join(' | ')}; name ${witness?.verdict ?? '-'}`);
		done++;
		if (done % 20 === 0 || i === opt.first + opt.cards - 1) {
			const f = (c: Record<Outcome, number>) => `right ${String(c.right).padStart(4)}  one-of ${String(c.oneOf).padStart(4)}  rejected ${String(c.unread).padStart(4)}  WRONG ${String(c.wrong).padStart(3)}`;
			const lines = [...rows.entries()].sort((a, b) => (a[0] === 'ALL' ? -1 : b[0] === 'ALL' ? 1 : a[0].localeCompare(b[0]))).flatMap(([k, v]) => [
				`${k} (${v.n} cards, ${Math.round(v.ms / v.n)} ms each)`,
				`  before the rule:            ${f(v.before)}`,
				`  rule, twins same drawer:    ${f(v.same)}`,
				`  rule, twins differ:         ${f(v.differ)}`,
				`  mark looks: right ${v.markRight}, unknown ${v.markUnknown}, WRONG ${v.markWrong}`
			]);
			const txt = [
				`Twin rule on rendered cards (rendered text is not a photo), ${new Date().toISOString()}, ${((Date.now() - start) / 60000).toFixed(0)} min on one core`,
				`${done} cards, all from the ${family.length} printings that have a twin; conditions in turn: ${CONDS.map((c) => c.label).join(', ')}.`,
				'Settings as on the run page: strips, limits, two looks must agree, name check, Strict on. "one-of": taken and noted as one of the twins.',
				'',
				...lines,
				'',
				'--- cases ---',
				...detail
			].join('\n');
			writeFileSync(join(opt.out, 'twins.txt'), txt + '\n');
			writeFileSync(join(opt.out, 'twins.json'), JSON.stringify({ done, rows: Object.fromEntries(rows), measures }));
			console.log(`${done} cards: before wrong ${rows.get('ALL')!.before.wrong}, same ${rows.get('ALL')!.same.wrong}, differ ${rows.get('ALL')!.differ.wrong}, mark wrong ${rows.get('ALL')!.markWrong}`);
		}
	}
}
