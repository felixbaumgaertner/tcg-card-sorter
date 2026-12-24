// Full order, pass 2+: the stack of the pass before as a second witness (src/lib/run/sequence.ts,
// src/lib/reader/expect.ts), measured on rendered cards (rendered text is not a photo).
// For cards the run page would reject (not read, or refused by Strict / the twin rule): does the
// evidence of the looks single out the true card when the list expects it? And does it ever speak
// for ANOTHER card (the list expects the neighbour in the order, the true card lies there)?
//   cd app && UV_THREADPOOL_SIZE=1 nice -n 10 node scripts/sweep/run.mjs listword [cards] [first]
// Writes listword.txt next to this file.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardByPrint, cards, sets, familyMarks, type Card } from '../../src/lib/cards';
import { codeSpan } from '../../src/lib/code';
import { defaultDock, readDock, readNameZone, type DockSettings, type Turn } from '../../src/lib/reader/dock';
import { singleOut } from '../../src/lib/reader/expect';
import { nameWitness, secondOpinion, twinOpinion, type NameWitness } from '../../src/lib/reader/name';
import type { Line, Picture } from '../../src/lib/reader/reader';
import { agreeingLook, type Look } from '../../src/lib/run/session';
import { goalOrder } from '../../src/lib/sort/passes';
import { draw, known, loadModels, printed, rng, shot, zero, type Cond } from './sweep';

const CONDS: { label: string; cond: Cond }[] = [
	{ label: 'blur 2', cond: { res: 10, s: { ...zero(), blur: 2 } } },
	{ label: 'motion 2', cond: { res: 10, s: { ...zero(), motion: 2 } } },
	{ label: 'cover 1', cond: { res: 10, s: { ...zero(), cover: 1 } } },
	{ label: 'glare 3', cond: { res: 10, s: { ...zero(), glare: 3 } } },
	{ label: 'cover 2', cond: { res: 10, s: { ...zero(), cover: 2 } } },
	{ label: 'motion 3', cond: { res: 10, s: { ...zero(), motion: 3 } } },
	{ label: 'blur 3', cond: { res: 10, s: { ...zero(), blur: 3 } } },
	{ label: 'blur 1 + jpeg 2 at 8 px/mm', cond: { res: 8, s: { ...zero(), blur: 1, jpeg: 2 } } }
];

interface Row {
	n: number;
	taken: number;
	wrongTaken: number;
	rejected: number;
	/** Of the rejected: the list's word for the true card, neighbours far away in the order / next to it. */
	farYes: number;
	nearYes: number;
	/** Of the rejected: a word for the card next in the order although the true card lies there. */
	wrongWithTruthNear: number;
	wrongWithTruthAway: number;
	how: Record<string, number>;
}
const newRow = (): Row => ({ n: 0, taken: 0, wrongTaken: 0, rejected: 0, farYes: 0, nearYes: 0, wrongWithTruthNear: 0, wrongWithTruthAway: 0, how: {} });

export async function main(opt: { cards: number; first: number; out: string }) {
	const start = Date.now();
	const models = await loadModels();
	const order = goalOrder(cards, sets.map((s) => s.id));
	const at = new Map(order.map((c, i) => [c.id, i]));
	const usable = order.filter((c) => {
		const back = codeSpan(printed(c).text);
		return back && cardByPrint(back.code.set, back.code.number, back.code.total) === c;
	});
	const R = rng(20261226);
	const pool = [...usable];
	for (let i = pool.length - 1; i > 0; i--) {
		const j = Math.floor(R() * (i + 1));
		[pool[i], pool[j]] = [pool[j], pool[i]];
	}
	const settings: DockSettings = { ...defaultDock, fallback: false, known, markCheck: (code) => {
			const c = cardByPrint(code.set, code.number, code.total);
			return c ? familyMarks(c) : null;
		}
	};
	const rows = new Map<string, Row>();
	const rowOf = (k: string) => rows.get(k) ?? (rows.set(k, newRow()), rows.get(k)!);
	const wrong: string[] = [];
	let done = 0;
	for (let i = opt.first; i < opt.first + opt.cards; i++) {
		const card = pool[i % pool.length];
		const { label, cond } = CONDS[i % CONDS.length];
		const r = rng(9000011 * (i + 1));
		const d = await draw(card, cond, r);
		let n = 0;
		let lastRead: { pic: Picture; turn: Turn | null; weakest: number } | null = null;
		let lastSeen: { pic: Picture; turn: Turn | null } | null = null;
		const lines: Line[] = [];
		const once = async (): Promise<Look> => {
			const k = n++;
			const pic = await shot(d, cond, i * 37 + k);
			const raw = await readDock(pic, d.dock, models, { ...settings, variant: (k % 2 ? 1 : 0) as 0 | 1 });
			const c = raw.code ? (cardByPrint(raw.code.set, raw.code.number, raw.code.total) ?? null) : null;
			if (c) lastRead = { pic, turn: raw.turn, weakest: raw.weakest };
			lastSeen = { pic, turn: raw.turn ?? lastSeen?.turn ?? null };
			lines.push(...raw.lines);
			return { code: raw.code?.id ?? null, card: c, faults: [], ms: raw.ms, mark: raw.mark?.verdict, markNote: raw.mark?.why };
		};
		// The run page: two looks that agree, then the name, Strict and the twin rule (full order: twins differ).
		let look = await agreeingLook(once, 8);
		let weak: Card | null = null;
		const lr = lastRead as { pic: Picture; turn: Turn | null; weakest: number } | null;
		if (look.card && lr) {
			const twin = twinOpinion(look.card, { sameDrawer: false, mark: look.mark ?? null });
			let witness: NameWitness | null = null;
			if (!twin.refuse && lr.turn !== null) witness = nameWitness((await readNameZone(lr.pic, d.dock, models, settings, lr.turn)).lines.map((l) => l.text), look.card, cards);
			const no = twin.refuse ?? secondOpinion(look.card, lr.weakest, witness, { strict: true });
			if (no) {
				if (twin.refuse || no.startsWith('strict:')) weak = look.card;
				look = { ...look, card: null };
			}
		}
		const keys = ['ALL', label];
		for (const k of keys) rowOf(k).n++;
		if (look.card) {
			for (const k of keys) {
				rowOf(k).taken++;
				if (look.card.id !== card.id) rowOf(k).wrongTaken++;
			}
		} else {
			const ls = lastSeen as { pic: Picture; turn: Turn | null } | null;
			let name: string[] | null = null;
			if (ls && ls.turn !== null) name = (await readNameZone(ls.pic, d.dock, models, settings, ls.turn)).lines.map((l) => l.text);
			const evidence = { code: lines, name, weak };
			const p = at.get(card.id)!;
			const far = [card, ...Array.from({ length: 6 }, () => order[Math.floor(r() * order.length)]).filter((c) => c.id !== card.id)];
			const near = [card, ...[-1, 1, -2, 2, -3, 3].map((k) => order[p + k]).filter(Boolean)];
			const farWord = singleOut(far, evidence, cards, new Set(far.map((c) => c.id)));
			const nearWord = singleOut(near, evidence, cards, new Set(near.map((c) => c.id)));
			// The list is wrong here: it expects the card next in the order, the true card lies on the platform.
			const others = [order[p + 1], order[p - 1]].filter(Boolean);
			let wrongNear = 0;
			let wrongAway = 0;
			for (const other of others) {
				const q = at.get(other.id)!;
				const around = [-1, 1, -2, 2, -3, 3].map((k) => order[q + k]).filter(Boolean);
				const withTruth = singleOut([other, ...around], evidence, cards, new Set([other, ...around].map((c) => c.id)));
				const without = singleOut([other, ...around.filter((c) => c.id !== card.id)], evidence, cards, new Set([other.id]));
				if (withTruth.card) wrongNear++;
				if (without.card) {
					wrongAway++;
					wrong.push(`trial ${i}: ${card.id} under ${label}, the list expects ${other.id} and the true card is not expected close by: word given (${without.why}); lines ${lines.map((l) => `"${l.text}" ${l.scores.map((s) => s.toFixed(2)).join(' ')}`).join(' | ')}; name ${JSON.stringify(name)}`);
				}
				if (withTruth.card) wrong.push(`trial ${i}: ${card.id} under ${label}, the list expects ${other.id} and the true card IS expected close by: word given (${withTruth.why})`);
			}
			for (const k of keys) {
				const row = rowOf(k);
				row.rejected++;
				if (farWord.card) row.farYes++;
				if (nearWord.card) row.nearYes++;
				row.wrongWithTruthNear += wrongNear;
				row.wrongWithTruthAway += wrongAway;
				const why = farWord.card ? `yes: ${farWord.why}` : `no: ${farWord.why.replace(/[A-Z]{2,3}-[^ ]+/g, 'X')}`;
				row.how[why] = (row.how[why] ?? 0) + 1;
			}
		}
		done++;
		if (done % 20 === 0 || i === opt.first + opt.cards - 1) {
			const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)} %` : '-');
			const txt = [
				`The list of the pass before as a second witness, on rendered cards (rendered text is not a photo), ${new Date().toISOString()}, ${((Date.now() - start) / 60000).toFixed(0)} min on one core`,
				`${done} cards; conditions in turn: ${CONDS.map((c) => c.label).join(', ')}. Decision as on the run page in a full order (two looks agree, name check, Strict, twin rule).`,
				'"word, far": the expected card is the true one and the six cards expected around it are from elsewhere in the order (typical for passes 2 and 3).',
				'"word, next": the six cards expected around it are its neighbours in the order (the last pass: the hardest case).',
				'"WRONG word": the list expects the card next in the order, but the true card lies there (2 tries per rejected card): with the true card expected close by / not expected close by.',
				'',
				'condition                        cards  taken  wrong  rejected | word, far   word, next | WRONG word (true card close by)  WRONG word (not close by)',
				...[...rows.entries()].sort((a, b) => (a[0] === 'ALL' ? -1 : b[0] === 'ALL' ? 1 : a[0].localeCompare(b[0]))).map(([k, v]) =>
					`${k.padEnd(32)} ${String(v.n).padStart(5)}  ${String(v.taken).padStart(5)}  ${String(v.wrongTaken).padStart(5)}  ${String(v.rejected).padStart(8)} | ${`${v.farYes} (${pct(v.farYes, v.rejected)})`.padStart(10)}  ${`${v.nearYes} (${pct(v.nearYes, v.rejected)})`.padStart(10)} | ${String(v.wrongWithTruthNear).padStart(10)} of ${v.rejected * 2}                ${String(v.wrongWithTruthAway).padStart(6)} of ${v.rejected * 2}`
				),
				'',
				'Why (all conditions, neighbours far):',
				...Object.entries(rows.get('ALL')?.how ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${String(v).padStart(4)}  ${k}`),
				'',
				'Wrong words:',
				...(wrong.length ? wrong : ['  none'])
			].join('\n');
			writeFileSync(join(opt.out, 'listword.txt'), txt + '\n');
			console.log(`${done} cards: rejected ${rows.get('ALL')!.rejected}, word far ${rows.get('ALL')!.farYes}, next ${rows.get('ALL')!.nearYes}, wrong ${rows.get('ALL')!.wrongWithTruthNear}/${rows.get('ALL')!.wrongWithTruthAway}`);
		}
	}
}
