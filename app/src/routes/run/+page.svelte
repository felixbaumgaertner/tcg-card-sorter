<script lang="ts">
	import { onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import '../../lib/pages.css';
	import Nav from '../../lib/Nav.svelte';
	import { cardById, cardByPrint, cards, familyMarks, twinCards, type Card } from '../../lib/cards';
	import type { PrintedCode } from '../../lib/code';
	import sample from '../../lib/data/prices.sample.json';
	import { BleLink } from '../../lib/link/ble';
	import type { MachineLink } from '../../lib/link/link';
	import { MockMachine } from '../../lib/link/mock';
	import { SerialLink } from '../../lib/link/serial';
	import { grab, loadModels, selfTestNote, setLight, setZoom, startCamera, stopCamera, usedEngine, type Camera } from '../../lib/reader/browser';
	import { readDock, readNameZone, type Turn } from '../../lib/reader/dock';
	import { nameWitness, secondOpinion, twinOpinion } from '../../lib/reader/name';
	import { singleOut } from '../../lib/reader/expect';
	import type { Line } from '../../lib/reader/reader';
	import { expectedStack } from '../../lib/run/sequence';
	import { BUTTON_COUNT, BUTTON_TOOK, ownerWords, pauseKind } from '../../lib/run/words';
	import { running } from '../../lib/running.svelte';
	import { nextFrame } from '../../lib/reader/frames';
	import { checkTopView, topView } from '../../lib/reader/geometry';
	import { addRow, drawerContents, drawerStates, emptyDrawer, emptyInventory, isFull, moveRow, takeBack, toCsv, totalValue, type Inventory, type LogRow } from '../../lib/run/inventory';
	import { agreeingLook, defaultRun, SortRun, type Entry, type Look } from '../../lib/run/session';
	import { buildSim, type Sim } from '../../lib/run/simulate';
	import { sets } from '../../lib/cards';
	import { drawerInPass, gathering, goalOrder, places, planPasses } from '../../lib/sort/passes';
	import { MODES, planCard, problems, sortDrawers, type Mode, type Plan, type Prices } from '../../lib/sort/planner';
	import { dockFor, loadDock, loadOrder, loadOrderBook, loadRun, loadSort, saveOrder, saveOrderBook, saveRun, saveSort } from '../../lib/store';

	const prices = sample as Prices;
	const sort = loadSort();
	const setup = loadDock();
	let mode = $state<Mode>(sort.mode);
	$effect(() => saveSort(mode, sort.settings));

	// Full order by set and number: pass 0 = not used (the tables of the sort page apply).
	const order = loadOrder(sets.map((x) => x.id));
	// M9: the pass and the other run settings outlive a reload; a pass back at 0 would sort by the tables.
	const kept = loadRun();
	let orderPass = $state(sort.mode === 'setnum' ? kept.orderPass : 0);
	let frozen = $state(order.frozen);
	let frozenFrom = $state(order.frozenFrom ?? 'log');
	/** What pass 1 of the order run under way was started with: must not change before the last pass. */
	let fixed = $state(order.fixed ?? null);
	const keepOrder = () => saveOrder({ ...order, frozen: $state.snapshot(frozen), frozenFrom, fixed: $state.snapshot(fixed) });
	/** What each pass put into each drawer, card by card: the next pass's stack is known from it. */
	let orderBook = loadOrderBook();
	function pile(drawer: number, id: string, put: boolean) {
		if (mode !== 'setnum' || orderPass < 1 || !fixed || !id || simSeed !== null) return;
		if (!orderBook || orderBook.at !== fixed.at) orderBook = { at: fixed.at, passes: {} };
		const piles = (orderBook.passes[orderPass] ??= Array.from({ length: 11 }, () => [] as string[]));
		if (put) piles[drawer].push(id);
		else {
			const at = piles[drawer].lastIndexOf(id);
			if (at >= 0) piles[drawer].splice(at, 1);
		}
		saveOrderBook(orderBook);
	}
	/** Pass 2 and later: the stack as the pass before built it, if the page saw all of that pass. */
	function expectedNow(): string[] | undefined {
		if (mode !== 'setnum' || orderPass < 2 || !fixed || !orderPlan || orderBook?.at !== fixed.at || simSeed !== null) return undefined;
		const before = orderBook.passes[orderPass - 1];
		// A pass that was begun already (stopped and started again) has no known place in the list: no check then.
		if (!before || orderBook.passes[orderPass]?.some((p) => p.length)) return undefined;
		const list = expectedStack(before, gathering(orderPlan, orderPass - 1).order, orderPlan.reversing);
		return list.length ? list : undefined;
	}
	const orderPlan = $derived.by(() => {
		const drawers = sortDrawers(sort.settings);
		return drawers.length >= 2 ? planPasses(frozen ?? goalOrder(cards, order.sets).map((c) => c.id), drawers, order.reversing) : null;
	});
	const orderPlaces = $derived(orderPlan ? places(orderPlan) : null);
	/** The drawer for a card: from the sort tables, or from the pass of the full order. */
	function planFor(card: Parameters<typeof planCard>[0]): Plan {
		if (mode !== 'setnum' || orderPass === 0) return planCard(card, mode, sort.settings, prices);
		const reject = (reason: string): Plan => ({ drawer: sort.settings.rejectDrawer, kind: 'reject', reason, row: 'order' });
		if (!card) return reject('not read');
		if (!orderPlan || !orderPlaces) return reject('no pass plan');
		const drawer = drawerInPass(orderPlan, orderPlaces, card.id, orderPass);
		return drawer === 0 ? reject('not part of the order') : { drawer, kind: 'sorted', reason: `pass ${orderPass} of ${orderPlan.passes}`, row: 'order' };
	}
	/** Numbers only the kinds in the session log. Must be done before pass 1, never between passes. */
	function freeze() {
		const own = new Set(inventory.log.map((r) => r.id).filter(Boolean));
		frozen = goalOrder(cards, order.sets).map((c) => c.id).filter((id) => own.has(id));
		frozenFrom = 'log';
		keepOrder();
		orderPass = 0;
	}
	/** Pass 1 without a fixed numbering: the whole list as it is now is fixed, so that a new card list between passes cannot shift the piles. */
	function freezeList() {
		frozen = goalOrder(cards, order.sets).map((c) => c.id);
		frozenFrom = 'list';
		keepOrder();
	}
	function unfreeze() {
		frozen = null;
		keepOrder();
		orderPass = 0;
	}

	// "?sim=7&cards=500": the whole page runs against the pretend machine with random faults.
	const query = new URLSearchParams(location.search);
	const simSeed = query.has('sim') ? Number(query.get('sim')) || 1 : null;
	let sim: Sim | null = null;

	type LinkKind = 'mock' | 'ble' | 'serial';
	let linkKind = $state<LinkKind>(simSeed === null && BleLink.available() ? 'ble' : 'mock');
	let eyes = $state<'camera' | 'pretend'>(setup && simSeed === null ? 'camera' : 'pretend');
	let count = $state(simSeed === null ? 0 : Number(query.get('cards')) || 500);
	let onFault = $state<'stop' | 'reject'>(kept.onFault);
	let twice = $state(kept.twice);
	let nameCheck = $state(kept.nameCheck);
	let strict = $state(kept.strict);
	$effect(() => {
		if (simSeed === null) saveRun({ onFault, twice, nameCheck, strict, orderPass });
	});
	let pretendUnread = $state(5);
	let pairCode = $state(simSeed === null ? (localStorage.getItem('pair-code') ?? '') : '471100');

	let link: MachineLink | null = null;
	let run: SortRun | null = null;
	let connected = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);
	// The run is a plain object; this number is bumped whenever it changes, so the page redraws.
	let beat = $state(0);
	const view = $derived.by(() => {
		void beat;
		if (!run) return null;
		const last = run.entries.at(-1);
		return {
			state: run.state,
			message: run.message,
			linkLost: run.linkLost,
			locked: run.locked,
			needsHome: run.needsHome,
			needsLevel: run.needsLevel,
			pausing: run.pausing,
			lastOther: run.lastOther,
			boardCount: run.boardCount,
			drift: run.drift,
			offerCounted: run.offerCounted,
			doubts: run.doubts.map((e) => ({ entry: e, card: e.card, name: e.name ?? e.code ?? 'unread card', drawer: e.sent, ...doubtWords(e.reason) })),
			boardPaused: run.boardPaused,
			linesLost: run.linesLost,
			last: last ? { ...last } : null,
			summary: run.summary(),
			pauses: run.pauses,
			finishedLine: run.finishedLine,
			aside: run.aside,
			listed: run.listed,
			listOff: run.seq?.off ?? false,
			listOn: run.seq !== null,
			log: run.log.slice(-40).join('\n')
		};
	});
	const going = $derived(view !== null && ['feeding', 'looking', 'moving'].includes(view.state));
	// No "new version: reload now" while a run is going or paused.
	$effect(() => {
		running.on = view !== null && view.state !== 'idle' && view.state !== 'finished';
		return () => (running.on = false);
	});

	// --- what lies where -----------------------------------------------------------------------------

	// R5-1: the card that is on its way and the red "look by hand" list outlive a reload: they are
	// written the moment they change (one small entry, not the log).
	const OPEN_KEY = 'run-open-v1';
	let openStored = '';
	function keepOpen() {
		if (simSeed !== null || !run) return;
		const text = JSON.stringify(run.snapshot());
		if (text === openStored) return;
		openStored = text;
		try {
			localStorage.setItem(OPEN_KEY, text);
		} catch (e) {
			storeError = `The card on its way could not be stored on this device (${e instanceof Error ? e.name : 'error'}). Do not reload this page during the run.`;
		}
	}
	function loadOpen(): ReturnType<SortRun['snapshot']> | null {
		try {
			return JSON.parse(localStorage.getItem(OPEN_KEY) ?? 'null');
		} catch {
			return null;
		}
	}

	const INVENTORY_KEY = 'inventory-v1';
	function loadInventory(): Inventory {
		try {
			const saved = JSON.parse(localStorage.getItem(INVENTORY_KEY) ?? 'null') as Inventory | null;
			if (saved?.log && saved.drawers?.length === 11) return saved;
		} catch {
			/* start afresh */
		}
		return emptyInventory();
	}
	let inventory = $state<Inventory>(simSeed === null ? loadInventory() : emptyInventory());
	// M8: the log grows with every card; it is written at most every 2 s, at once when the run
	// stands or the page is hidden, and a full store is said instead of breaking the run.
	let storeError = $state<string | null>(null);
	let writeTimer: ReturnType<typeof setTimeout> | null = null;
	function writeInventory() {
		if (writeTimer) clearTimeout(writeTimer);
		writeTimer = null;
		if (simSeed !== null) return;
		try {
			localStorage.setItem(INVENTORY_KEY, JSON.stringify(inventory));
			storeError = null;
		} catch (e) {
			storeError = `The session log could not be stored on this device (${e instanceof Error ? e.name : 'error'}). It is complete in this page: download the CSV before closing it.`;
		}
	}
	function keepInventory(now = false) {
		if (simSeed !== null) return;
		if (now || !run || !['feeding', 'looking', 'moving'].includes(run.state)) return writeInventory();
		writeTimer ??= setTimeout(writeInventory, 2000);
	}
	const onHide = () => document.visibilityState === 'hidden' && writeInventory();
	document.addEventListener('visibilitychange', onHide);
	window.addEventListener('pagehide', writeInventory);
	const capacity = $derived(simSeed === null ? sort.settings.capacity : new Array<number>(10).fill(0));
	const tiles = $derived(drawerStates(inventory, capacity));
	const worth = $derived(totalValue(inventory));
	let open = $state<number | null>(null);
	const contents = $derived(open === null ? [] : drawerContents(inventory, open));
	let copied = $state(false);

	/** Cards the board has confirmed go into the inventory, once each. */
	let booked = new Map<Entry, LogRow>();
	function book() {
		if (!run) return;
		let added = false;
		for (const e of run.entries) {
			const row = booked.get(e);
			if (row) {
				// L4, H3: the board's later word on a card that is already in the log.
				if (e.doneSlot === null && e.undone && !row.check.includes('count taken back')) {
					pile(row.drawer, row.id, false);
					takeBack(inventory, row, 'count taken back by the machine: the card slid back onto the platform');
					added = true;
				} else if (e.doneSlot !== null && e.doneSlot !== row.drawer) {
					if (row.kind === 'sorted') {
						pile(row.drawer, row.id, false);
						pile(e.doneSlot, row.id, true);
					}
					moveRow(inventory, row, e.doneSlot);
					added = true;
				}
				continue;
			}
			if (e.doneSlot === null) continue;
			// R5-1: booked before a reload: its line is in the stored log (unless that was not written in time).
			if (e.stored) {
				const old = inventory.log.findLast((r) => r.time === e.time && r.drawer === e.doneSlot && r.code === (e.code ?? ''));
				if (old) {
					booked.set(e, old);
					continue;
				}
			}
			const fresh: LogRow = {
				time: e.time,
				code: e.code ?? '',
				id: e.id ?? '',
				name: e.name ?? '',
				drawer: e.doneSlot,
				kind: e.looks === 0 ? 'machine' : e.kind,
				price: e.id ? (prices.eur[e.id] ?? null) : null,
				ms: e.lookMs,
				check: [e.check, e.oneOf ? `one of ${e.oneOf.join(' / ')}: the reader cannot tell them apart (same drawer)` : ''].filter(Boolean).join('; '),
				...(e.oneOf ? { oneOf: [...e.oneOf] } : {}),
				...(e.listed ? { listed: e.listed } : {})
			};
			addRow(inventory, fresh);
			if (fresh.kind === 'sorted') pile(fresh.drawer, fresh.id, true);
			// The row as the page's state holds it (a proxy), so that later corrections find it.
			booked.set(e, inventory.log.at(-1)!);
			added = true;
		}
		if (added) keepInventory();
	}
	/** A red-list reason is "<why this drawer> (<why to look>)": the owner reads why to look first. */
	function doubtWords(reason: string): { why: string; plan: string } {
		const m = reason.match(/^(.*?) \((.*)\)$/s);
		if (!m) return { why: reason, plan: '' };
		const why = m[2].charAt(0).toUpperCase() + m[2].slice(1);
		return { why: ownerWords(why.endsWith('.') ? why : `${why}.`), plan: m[1] };
	}
	/** `status` was asked on this connection (it tells of a paused run this page does not know). */
	let statusAsked = false;
	function changed() {
		book();
		keepOpen();
		if (run?.refusedCode && simSeed === null) localStorage.removeItem('pair-code');
		if (run?.paired && !statusAsked && simSeed === null) {
			statusAsked = true;
			void run.askStatus();
		}
		// The run stands: nothing may be left unwritten.
		if (writeTimer && run && !['feeding', 'looking', 'moving'].includes(run.state)) writeInventory();
		beat++;
	}
	// The board counts the cards per drawer too and takes none above its limit (98 / 48). The owner's
	// word "emptied" goes to both. If it could not be sent (no connection), it is owed and sent with
	// the next comparison of the counts.
	let owed = new Set<number>();
	/** Drawers where the machine counts more cards than this page, and nobody said they were emptied. */
	let boardAhead = $state<{ drawer: number; board: number; page: number }[]>([]);
	function emptied(drawer: number) {
		emptyDrawer(inventory, drawer);
		keepInventory(true);
		boardAhead = boardAhead.filter((b) => b.drawer !== drawer);
		void tellEmptied(drawer);
	}
	function emptiedAll() {
		for (let d = 1; d <= 10; d++) emptyDrawer(inventory, d);
		keepInventory(true);
		boardAhead = [];
		void tellEmptied('all');
	}
	async function tellEmptied(what: number | 'all') {
		const sent = run && connected ? await run.emptied(what) : false;
		for (let d = 1; d <= 10; d++) {
			if (what !== 'all' && what !== d) continue;
			if (sent) owed.delete(d);
			else owed.add(d);
		}
	}
	/** The board told its drawer counts (after `status`): bring page and board into step. */
	function squareDrawers(fill: number[]) {
		if (!run || simSeed !== null) return;
		const ahead: typeof boardAhead = [];
		for (let d = 1; d <= 10; d++) {
			const page = inventory.drawers[d].length;
			// The board has forgotten (power-off), or an "emptied" is owed: the page's book is sent.
			if (fill[d] < page || (owed.has(d) && fill[d] !== page)) void run.setDrawer(d, page);
			else if (fill[d] > page) ahead.push({ drawer: d, board: fill[d], page });
			owed.delete(d);
		}
		boardAhead = ahead;
	}
	/** The owner says the page's number is right for that drawer. */
	function trustPage(drawer: number) {
		void run?.setDrawer(drawer, inventory.drawers[drawer].length);
		boardAhead = boardAhead.filter((b) => b.drawer !== drawer);
	}
	function clearSession() {
		if (!confirm('Forget the whole session log and all drawer counts?')) return;
		inventory = emptyInventory();
		booked = new Map();
		keepInventory(true);
	}
	function download() {
		const url = URL.createObjectURL(new Blob([toCsv(inventory.log)], { type: 'text/csv' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = `card-sorter-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 5000);
	}
	async function copyCsv() {
		await navigator.clipboard.writeText(toCsv(inventory.log));
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}

	// --- eyes ----------------------------------------------------------------------------------------

	let video = $state<HTMLVideoElement | null>(null);
	let camera = $state<Camera | null>(null);
	/** What the text reader runs on and what its self-test read. */
	let reader = $state('');
	/** The text reader's models are loaded and its self-test ran: only then may the first card be asked for. */
	let readerReady = $state(false);
	let readerError = $state('');
	const known = (code: PrintedCode) => cardByPrint(code.set, code.number, code.total) !== undefined;

	/** A 48 × 64 grey copy of the picture: two of them tell whether the picture moved (the arm swings after a servo step). */
	function small(pic: ImageData): Uint8Array {
		const out = new Uint8Array(48 * 64);
		for (let y = 0; y < 64; y++) {
			for (let x = 0; x < 48; x++) {
				const i = (Math.floor(((y + 0.5) * pic.height) / 64) * pic.width + Math.floor(((x + 0.5) * pic.width) / 48)) * 4;
				out[y * 48 + x] = (pic.data[i] * 299 + pic.data[i + 1] * 587 + pic.data[i + 2] * 114) / 1000;
			}
		}
		return out;
	}

	/** The last look at a card that lay right, read or not: evidence for the list of the pass before (sequence.ts). */
	let lastSeen: { pic: ImageData; turn: Turn | null; lines: Line[] } | null = null;
	/** After the reader gave up: does the evidence of the last looks single out the card the list expects? */
	async function listWord(neighbours: string[], look: Look, wanted: () => boolean): Promise<{ card: Card; why: string } | null> {
		const list = neighbours.map((id) => cardById(id));
		if (eyes !== 'camera' || !setup || !lastSeen || !run || list.some((c) => !c)) return null;
		let name: string[] | null = null;
		if (lastSeen.turn !== null && wanted()) {
			const zone = await readNameZone(lastSeen.pic, dockFor(setup, lastSeen.pic.width, lastSeen.pic.height), await loadModels(), setup.dock, lastSeen.turn);
			name = zone.lines.map((l) => l.text);
		}
		const out = singleOut(list as Card[], { code: lastSeen.lines, name, weak: look.weak ?? null }, cards, new Set(run.settings.expected ?? []));
		return out.card ? { card: out.card, why: out.why } : null;
	}
	/** The last look that named a card: its picture, for the name check. */
	let lastRead: { pic: ImageData; turn: Turn | null; weakest: number } | null = null;
	let looks = 0;

	/** One look through the camera: does the card lie right, and what is it. */
	async function cameraLook(): Promise<Look> {
		if (!setup || !camera || !video) throw new Error('camera or dock set-up missing');
		const models = await loadModels();
		const t0 = performance.now();
		// Never an old picture: only one the camera took after this look began (H6).
		await nextFrame(video, 1500, t0);
		const pic = grab(video);
		// M6: a picture of another shape than at set-up (phone turned, other camera) would put every strip in the wrong place.
		if (Math.abs(pic.width / pic.height - setup.width / setup.height) > 0.01) throw new Error(`the picture is ${pic.width}×${pic.height}, the dock was set up at ${setup.width}×${setup.height}: set up the dock reader again`);
		const thumb = small(pic);
		const dock = dockFor(setup, pic.width, pic.height);
		const geometry = setup.empty ? checkTopView(topView(pic, dock, setup.geometry), dock, setup.empty, setup.geometry) : null;
		if (geometry && !geometry.ok) return { code: null, card: null, faults: geometry.faults, ms: performance.now() - t0, thumb };
		// H4: only the strips, never a search of the whole picture (it could find another card's code).
		// H2: every other look cuts the strips differently, so two looks that agree are two readings.
		// Twins ("039" / "039a") that would go to different drawers: the place after the number is looked at too.
		const found = await readDock(pic, dock, models, { ...setup.dock, fallback: false, known, variant: looks++ % 2 ? 1 : 0, markCheck: (code) => {
				const c = cardByPrint(code.set, code.number, code.total) ?? null;
				return c && needsMark(c) ? familyMarks(c) : null;
			}
		});
		const c = found.code;
		const card = c ? (cardByPrint(c.set, c.number, c.total) ?? null) : null;
		if (card) lastRead = { pic, turn: found.turn, weakest: found.weakest };
		// Every look at this card counts as evidence: a line of an earlier look that speaks against is kept.
		lastSeen = { pic, turn: found.turn ?? lastSeen?.turn ?? null, lines: [...(lastSeen?.lines ?? []), ...found.lines] };
		return {
			code: c ? `${c.set} ${c.number}${c.total ? `/${c.total}` : ''}` : null,
			card,
			faults: geometry ? [] : null,
			ms: performance.now() - t0,
			thumb,
			why: found.why ?? undefined,
			mark: found.mark?.verdict,
			markNote: found.mark?.why
		};
	}
	/** Every twin of the card goes to the same drawer and, in a full order, to the same place. */
	function sameDrawer(card: Card): boolean {
		const mine = planFor(card);
		return twinCards(card).every((twin) => {
			const other = planFor(twin);
			if (other.drawer !== mine.drawer || other.kind !== mine.kind) return false;
			// Full order: two printings are two places, in every pass.
			return !(mode === 'setnum' && orderPass > 0 && mine.kind === 'sorted');
		});
	}
	const needsMark = (card: Card | null) => card !== null && twinCards(card).length > 0 && !sameDrawer(card);

	/** After the code: the name on the card and, in "strict", the certainty of the digits have the last word. */
	async function lastWord(look: Look, wanted: () => boolean): Promise<Look> {
		if (!look.card || eyes !== 'camera' || !setup || !lastRead) return look;
		const refuse = (why: string): Look => ({ ...look, card: null, why });
		// The twin rule holds whatever the other switches say: the name cannot tell twins apart.
		const card = look.card;
		const twin = twinOpinion(card, { sameDrawer: sameDrawer(look.card), mark: look.mark ?? null, note: look.markNote });
		// (the reading itself stays as evidence for the list of the pass before; alone it names no drawer)
		if (twin.refuse) return { ...refuse(twin.refuse), weak: card };
		if (twin.oneOf) look = { ...look, oneOf: twin.oneOf.map((c) => c.id) };
		if (!nameCheck && !strict) return look;
		const t0 = performance.now();
		let witness = null;
		if (nameCheck && lastRead.turn !== null) {
			// Skipping the check would switch it off without a word; out of time counts as unread.
			if (!wanted()) return refuse('no time left to check the name');
			const dock = dockFor(setup, lastRead.pic.width, lastRead.pic.height);
			const zone = await readNameZone(lastRead.pic, dock, await loadModels(), setup.dock, lastRead.turn);
			witness = nameWitness(zone.lines.map((l) => l.text), card, cards);
		}
		const no = secondOpinion(card, lastRead.weakest, witness, { strict });
		return no ? { ...refuse(no), ...(no.startsWith('strict:') ? { weak: card } : {}) } : { ...look, ms: look.ms + performance.now() - t0 };
	}

	/** No camera: a random card of the list, now and then unread. For trying the page on a computer. */
	let pretend: { after: number; look: Look } | null = null;
	async function pretendLook(): Promise<Look> {
		await new Promise((done) => setTimeout(done, 150));
		// The same card for every look until the machine has dropped it.
		const after = run?.entries.filter((e) => e.doneSlot !== null).length ?? 0;
		if (pretend?.after !== after) {
			const card = Math.random() * 100 < pretendUnread ? null : cards[Math.floor(Math.random() * cards.length)];
			pretend = { after, look: { code: card?.id.toUpperCase() ?? null, card, faults: [], ms: 150 } };
		}
		return pretend.look;
	}

	// --- connecting ----------------------------------------------------------------------------------

	// The screen must stay on while the phone sits on the arm.
	let wake: { release(): Promise<void> } | null = null;
	async function stayAwake() {
		try {
			wake = await (navigator as Navigator & { wakeLock?: { request(kind: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null;
		} catch {
			/* not offered or refused: the owner has to keep the screen on */
		}
	}
	// The lock is dropped whenever the page is hidden; take it again on return.
	const onVisible = () => document.visibilityState === 'visible' && connected && void stayAwake();
	document.addEventListener('visibilitychange', onVisible);

	async function sendCode() {
		if (!run || !pairCode.trim()) return;
		if (simSeed === null) localStorage.setItem('pair-code', pairCode.trim());
		await run.pair(pairCode.trim());
	}

	async function connect() {
		error = null;
		if (simSeed === null && linkKind !== 'mock' && eyes === 'pretend' && !confirm('Pretend camera with the real machine: the cards will go to RANDOM drawers. Only for trying the machine. Go on?')) return;
		busy = true;
		try {
			booked = new Map();
			if (simSeed !== null) {
				sim = buildSim({ cards: count, seed: simSeed, list: cards, mode, settings: sort.settings, prices, personMs: null, changed, pairCode: '471100' });
				(window as unknown as { __sim: Sim }).__sim = sim;
				link = sim.machine;
				run = sim.run;
				await link.open();
			} else {
				link = linkKind === 'mock' ? new MockMachine() : linkKind === 'ble' ? new BleLink() : new SerialLink();
				const once = () => (eyes === 'camera' ? cameraLook() : pretendLook());
				run = new SortRun(
					link,
					{
						// M10: `wanted` ends a look whose card is gone or whose time is up.
						look: async (wanted) => {
							lastSeen = null;
							return lastWord(await (twice ? agreeingLook(once, 8, undefined, wanted) : once()), wanted);
						},
						witness: listWord,
						plan: planFor,
						full: (drawer) => isFull(inventory, sort.settings.capacity, drawer),
						drawers: squareDrawers,
						changed
					},
					{ ...defaultRun }
				);
				run.restore(loadOpen());
				await link.open();
			}
			// The camera first: without it the machine must not be left connected with a run object.
			if (eyes === 'camera' && simSeed === null && !camera) {
				camera = await startCamera(video!);
				// A lamp that does not switch is no reason not to connect.
				await setLight(camera, true).catch(() => (error = 'The phone light could not be switched on.'));
				if (setup?.zoom && camera.zoom) await setZoom(camera, setup.zoom).catch(() => (error = `The zoom of the dock set-up (${setup.zoom}) could not be set.`));
				readerReady = false;
				readerError = '';
				void loadModels().then(
					() => {
						reader = `${usedEngine === 'webgpu' ? 'graphics chip' : 'processor'}, self-test ${selfTestNote}`;
						readerReady = true;
					},
					(e) => (readerError = e instanceof Error ? e.message : String(e))
				);
			}
			connected = true;
			homed = false;
			statusAsked = false;
			await sendCode();
			if (!pairCode.trim() && simSeed === null) {
				statusAsked = true;
				await run?.afterConnect();
			}
			void stayAwake();
			// Ask the browser not to throw the log away when the phone runs short of space.
			if (simSeed === null) void navigator.storage?.persist?.().catch(() => {});
		} catch (e) {
			// M5: nothing half-open stays behind; a second Connect must not find a live run.
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
			await link?.close().catch(() => {});
			stopCamera(camera, video);
			camera = null;
			link = null;
			run = null;
			connected = false;
		}
		busy = false;
		beat++;
	}

	/** After the line dropped: the same device again, then the code. The run stays paused. */
	async function reconnect() {
		if (!link || !run) return;
		error = null;
		busy = true;
		try {
			await link.reconnect();
			statusAsked = false;
			run.reconnected();
			await sendCode();
			// No pairing code (cable, or the guard is off): nothing else makes the board speak. Ask at once
			// whether it still holds the run and what it counted last, before the owner presses anything.
			if (!pairCode.trim()) await run.afterConnect();
		} catch (e) {
			error = `Could not connect again: ${e instanceof Error ? e.message : String(e)}. If the machine restarted after a dip of its supply voltage, its Bluetooth stays off until it is switched off and on: do that, wait a few seconds, then "Connect again". The platform must be levelled anew afterwards.`;
		}
		busy = false;
		beat++;
	}

	async function disconnect() {
		await link?.close().catch(() => {});
		await wake?.release().catch(() => {});
		wake = null;
		stopCamera(camera, video);
		camera = null;
		connected = false;
		run = null;
		beat++;
	}
	onDestroy(() => {
		writeInventory();
		document.removeEventListener('visibilitychange', onHide);
		window.removeEventListener('pagehide', writeInventory);
		document.removeEventListener('visibilitychange', onVisible);
		void disconnect();
	});

	/** Reasons not to start. Empty = fine. */
	const blockers = $derived.by(() => {
		const out: string[] = [];
		// The first look must not wait for the reader to load: the board gives a card 10 s, loading can take longer.
		if (connected && eyes === 'camera' && simSeed === null && camera && !readerReady)
			out.push(readerError ? `The text reader could not be loaded (${readerError}). Load the page again while online.` : 'The text reader is still loading (once after the page was opened; some seconds, on a slow phone up to a minute). Start is free as soon as it is ready.');
		if (mode === 'setnum' && orderPass > 0) {
			if (!orderPlan) out.push('Full order needs at least two sort drawers.');
			if (sort.settings.rejectDrawer < 0 || sort.settings.rejectDrawer > 10) out.push('Reject drawer must be 0 (stop) or 1 to 10.');
		} else out.push(...problems(sort.settings, mode).filter((p) => !/overlap|should have no upper/.test(p)));
		// H4: without the empty platform there is no "lies wrong" check, and the owner's rule "crooked or double: stop" would not exist.
		if (eyes === 'camera' && linkKind !== 'mock' && simSeed === null && setup && !setup.empty) out.push('The empty platform was not taken in the dock reader, so a crooked card or a double could not be seen. Take it there first (step "empty platform").');
		// M9: later passes need the numbering of pass 1.
		if (mode === 'setnum' && orderPass > 1 && !frozen) out.push(`Pass ${orderPass} needs the numbering that pass 1 fixed, and none is stored. Start again with pass 1.`);
		// Changing which drawers sort, or how the piles are fed, between passes breaks the order (plancheck).
		if (mode === 'setnum' && orderPass > 1 && fixed && (fixed.reject !== sort.settings.rejectDrawer || fixed.reversing !== order.reversing))
			out.push(
				`This full order was started (pass 1) with reject drawer ${fixed.reject || 'none'} and piles ${fixed.reversing ? 'turned over' : 'not turned over'}. Now the sort page says reject drawer ${sort.settings.rejectDrawer || 'none'} and piles ${order.reversing ? 'turned over' : 'not turned over'}. Between passes that breaks the order: set it back on the sort page, or start again with pass 1.`
			);
		if (mode === 'setnum' && orderPlan && orderPass > orderPlan.passes) out.push(`The plan has only ${orderPlan.passes} passes; choose the pass again.`);
		if (mode === 'value' && linkKind !== 'mock' && simSeed === null && /^SAMPLE/.test(prices.source)) out.push('The price list holds made-up sample prices: sorting real cards by value is switched off until a real price file is built.');
		return out;
	});
	/** The run has begun and is not over: the sort mode and pass must not change under it. */
	const midRun = $derived(view !== null && view.state === 'paused');

	// Once after the board's power-on the servos must be levelled, and they JUMP: only when the
	// owner says the platform is empty. Asked after every connect; the board also asks by itself.
	let homed = $state(false);
	async function home() {
		if (!run) return;
		homed = true;
		await run.home();
	}
	async function forget() {
		if (!run || !confirm('Forget this run on the machine? The drawer counts stay.')) return;
		await run.drop();
	}
	/** A card sent to a drawer when the board restarted: the owner has looked. */
	function settle(entry: Entry, fell: boolean) {
		if (!run) return;
		run.settleDoubt(entry, fell);
		// The run's list may have been started afresh since: book the card into the log here.
		if (fell && !booked.has(entry) && entry.doneSlot !== null) {
			addRow(inventory, { time: entry.time, code: entry.code ?? '', id: entry.id ?? '', name: entry.name ?? '', drawer: entry.doneSlot, kind: entry.kind, price: entry.id ? (prices.eur[entry.id] ?? null) : null, ms: entry.lookMs, check: 'found in the drawer by hand after a restart of the machine' });
			booked.set(entry, inventory.log.at(-1)!);
			keepInventory(true);
		}
		beat++;
	}
	/** A run stands paused on the board that this page did not start (the page was loaded anew). */
	async function takeOver(goOn: boolean) {
		if (!run) return;
		run.adopt();
		if (!goOn) await run.drop();
	}

	async function act(what: 'start' | 'stop' | 'resume' | 'counted' | 'tookoff' | 'pause') {
		if (!run) return;
		error = null;
		try {
			if (what === 'start') {
				if (blockers.length) return;
				if (simSeed === null) run.settings = { ...defaultRun, count, onFault, rejectDrawer: sort.settings.rejectDrawer, orderPass: mode === 'setnum' ? orderPass : 0 };
				if (mode === 'setnum' && orderPass === 1 && !frozen) freezeList();
				// Asked, never assumed: only the owner knows whether the drawers were emptied.
				const lying = inventory.drawers.reduce((n, d) => n + d.length, 0);
				const onBoard = run.boardDrawers?.fill.reduce((n, c) => n + c, 0) ?? 0;
				if (simSeed === null && (lying > 0 || onBoard > 0) && confirm(`Are ALL drawers empty now?\n\nOK: yes, all are empty (the counts are set to 0, here and on the machine).\nCancel: no, cards lie in them (the counts stay: ${lying} here, ${onBoard} on the machine).`)) emptiedAll();
				if (mode === 'setnum' && orderPass >= 1 && simSeed === null) {
					// Pass 1 with empty drawers begins a new order run; with cards in the drawers it goes on (the
					// rest of the stack, or the reject pile once more).
					const still = inventory.drawers.reduce((n, d) => n + d.length, 0);
					if (orderPass === 1 && (still === 0 || !fixed)) {
						fixed = { reject: sort.settings.rejectDrawer, reversing: order.reversing, at: Date.now() };
						orderBook = { at: fixed.at, passes: {} };
						saveOrderBook(orderBook);
						keepOrder();
					}
					// The stack check needs real reads: the pretend camera names random cards, it would only raise false alarms.
					run.settings = { ...run.settings, expected: eyes === 'camera' ? expectedNow() : undefined };
				}
				booked = new Map();
				await run.start();
			} else if (what === 'stop') await run.stop();
			else if (what === 'counted') await run.resume(true);
			else if (what === 'tookoff') await run.resume(false, true);
			else if (what === 'pause') await run.pause();
			else await run.resume();
		} catch (e) {
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
		}
	}

	/** The drawers named in a CHECK line. */
	const checkDrawers = $derived(view?.message.startsWith('CHECK') ? (view.message.split('\n')[0].match(/drawer (\d+) and its neighbours? (\d+)(?: and (\d+))?/)?.slice(1).filter(Boolean) ?? []) : []);
	const euro = (v: number) => `${v.toFixed(2)} €`;
	/** Pass 2+ of a full order: a card taken out is laid aside, also in the machine's words. */
	const aside = $derived(mode === 'setnum' && orderPass > 1);
	const kind = $derived(view ? pauseKind(view.message) : 'card');
	/**
	 * The machine's "Run finished: n sorted, m rejected" counts as rejected only what it rejected by
	 * itself; a card this page sent to the reject drawer is "sorted" for it. The owner reads one count.
	 */
	const finishedWords = $derived.by(() => {
		if (!view) return '';
		if (view.finishedLine && !/^Run finished/.test(view.finishedLine)) return view.finishedLine;
		const all = view.summary.sorted + view.summary.rejected;
		return `The run is over: ${all} card${all === 1 ? '' : 's'} went into drawers, ${view.summary.rejected} of them into the reject drawer.`;
	});
</script>

<svelte:head><title>Sorting run · Card Sorter</title></svelte:head>

<main class="page">
	{#if !going}<Nav />{/if}
	<h1>Sorting run{simSeed !== null ? ' (simulation)' : ''}</h1>

	{#if !connected}
		<p>
			The machine feeds a card and says "card ready". This page looks at it, picks the drawer from
			the <a href={resolve('/sort')}>sort tables</a> and answers.
		</p>
		<div class="row">
			<label>
				Machine
				<select bind:value={linkKind} disabled={simSeed !== null}>
					<option value="ble" disabled={!BleLink.available()}>Bluetooth{BleLink.available() ? '' : ': not in this browser'}</option>
					<option value="serial" disabled={!SerialLink.available()}>USB cable{SerialLink.available() ? '' : ': not in this browser'}</option>
					<option value="mock">Pretend machine</option>
				</select>
			</label>
			<label>
				Code from the board
				<input type="text" inputmode="numeric" maxlength="6" size="8" bind:value={pairCode} placeholder="6 digits" />
			</label>
			<label>
				Eyes
				<select bind:value={eyes} disabled={simSeed !== null}>
					<option value="camera" disabled={!setup}>Camera in the dock{setup ? '' : ' (set up the dock reader first)'}</option>
					<option value="pretend">Pretend camera (random cards)</option>
				</select>
			</label>
		</div>
		<div class="row">
			<button class="main big" onclick={connect} disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
		</div>
	{/if}

	{#if connected && !going}
		<div class="row">
			<label>
				Sort by
				<select bind:value={mode} disabled={midRun}>
					{#each MODES as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
				</select>
			</label>
			{#if mode === 'setnum' && orderPlan}
				<label>
					Set and number
					<select bind:value={orderPass} disabled={midRun}>
						<option value={0}>by the tables of the sort page</option>
						{#each Array.from({ length: orderPlan.passes }, (_, i) => i + 1) as p (p)}<option value={p}>full order: pass {p} of {orderPlan.passes}</option>{/each}
					</select>
				</label>
			{/if}
			<label>Cards (0 = until stopped) <input type="number" min="0" bind:value={count} /></label>
			<label>
				A card that lies wrong
				<select bind:value={onFault}>
					<option value="stop">stops the machine</option>
					<option value="reject">goes to the reject drawer</option>
				</select>
			</label>
			<label><input type="checkbox" bind:checked={twice} /> Two reads must agree</label>
			{#if eyes === 'camera'}
				<label><input type="checkbox" bind:checked={nameCheck} /> Check the name on the card</label>
				<label><input type="checkbox" bind:checked={strict} /> Strict: reject look-alike codes that are not certain</label>
			{/if}
			{#if eyes === 'pretend' && simSeed === null}
				<label>Pretend unread (%) <input type="number" min="0" max="100" bind:value={pretendUnread} /></label>
			{/if}
			<button onclick={disconnect}>Disconnect</button>
		</div>
		{#if eyes === 'camera' && setup && !setup.empty && linkKind === 'mock'}
			<p class="warn">The empty platform was not taken in the dock reader: cards are read, but not checked for lying right. With the real machine the run does not start like this.</p>
		{/if}
		{#if reader}<p class="note">Text reader: {reader}.</p>{/if}
		{#if mode === 'value'}<p class="note warn">Prices: {prices.source}.</p>{/if}
		{#if mode === 'setnum' && orderPlan}
			<p class="note">
				Full order: {orderPlan.kinds.length} card kinds ({frozen ? (frozenFrom === 'list' ? 'whole list as it was at pass 1, fixed' : 'only those of the session log, fixed') : 'whole list of the chosen sets; pass 1 fixes it'}), {orderPlan.passes} passes.
				{#if orderPass > 0}After this pass:{/if}
			</p>
			{#if orderPass > 0}
				<ol class="note">
					{#each gathering(orderPlan, orderPass, sort.settings.rejectDrawer).steps as step (step)}<li>{step}</li>{/each}
					<li>Then press "All drawers emptied".</li>
				</ol>
			{/if}
			<div class="row">
				{#if frozen}
					<button onclick={unfreeze} disabled={orderPass > 1}>Number the whole list again</button>
				{:else}
					<button onclick={freeze} disabled={orderPass > 1 || !inventory.log.length}>Number only the cards of the session log (before pass 1)</button>
				{/if}
				<button onclick={emptiedAll}>All drawers emptied</button>
			</div>
		{/if}
	{/if}

	{#if view}
		<!-- The part to read from a step away. -->
		<section class="status {view.state}" class:alarm={view.state === 'paused' || view.linkLost || view.locked} aria-live="polite">
			{#if view.linkLost}
				<h2>Connection lost</h2>
				{#if view.locked}<p class="why">{view.message}</p>{:else}<p>The machine finishes the card in work and pauses by itself.</p>{/if}
				<button class="main big" onclick={reconnect} disabled={busy}>{busy ? 'Connecting…' : 'Connect again'}</button>
			{:else if view.locked}
				<h2>The board wants its code</h2>
				<p>Six digits, printed by the board on its USB line at start-up. Three wrong codes lock it for 30 s and longer.</p>
				<p class="why">{view.message}</p>
				<div class="row centre">
					<input type="text" inputmode="numeric" maxlength="6" size="8" bind:value={pairCode} aria-label="Code from the board" />
					<button class="main big" onclick={sendCode} disabled={!/^\d{6}$/.test(pairCode.trim())}>Send the code</button>
				</div>
			{:else if view.needsLevel}
				<h2>Level platform and gate by hand</h2>
				<p class="steps">The board was switched on and does not know where its servos stand. They are limp now: turn the platform and the gate level with your fingers and take any card off. Their first pulse makes them jump if they do not stand level.</p>
				<p class="why">{view.message}</p>
				<button class="main big" onclick={() => confirm('Platform and gate stand level, and the platform is empty?') && run?.homeLevel()}>Both are level, platform is empty</button>
			{:else if view.needsHome || (!homed && (view.state === 'idle' || view.state === 'finished'))}
				<h2>Is the platform empty?</h2>
				<p class="steps">Take any card off the platform. Then the two servos are set level. If the machine was just switched on, it asks you in the next step to level them by hand first.</p>
				{#if view.needsHome}<p class="why">{view.message}</p>{/if}
				<button class="main big" onclick={home}>Platform is empty: set level</button>
			{:else if view.pausing}
				<h2>Wait…</h2>
				<p class="steps">The machine finishes the card in work. Do NOT pull a drawer yet.</p>
			{:else if view.state === 'paused' && /Paused on request|is full/.test(view.message)}
				<h2>{view.last?.full || /Drawer \d+ is full/.test(view.message) ? `Drawer ${view.message.match(/drawer (\d+) is full/i)?.[1] ?? ''} is full` : 'Paused: drawers may come out now'}</h2>
				{#if mode === 'setnum' && orderPass > 0}
					<p class="warn">FULL ORDER: KEEP the pile you take out, without shuffling, and remember its drawer. It is the EARLIER part of that drawer: at gathering it goes UNDER the cards that fall into the drawer afterwards{order.reversing ? ' (join the parts first, then turn the whole pile over)' : ''}.</p>
				{/if}
				<p class="steps">Take the drawer out, empty it, push it back in, and say which one. {view.message.includes('Take the card off the platform') ? 'Take the card off the platform and put it back on the stack.' : 'A card on the platform stays there.'} Resume only when every drawer is back.</p>
				<div class="row centre">
					{#each tiles.filter((t) => t.count > 0 || String(t.drawer) === view?.message.match(/drawer (\d+) is full/i)?.[1]) as t (t.drawer)}
						<button onclick={() => emptied(t.drawer)}>I emptied drawer {t.drawer} ({t.count})</button>
					{/each}
				</div>
				<p class="why">{ownerWords(view.message, aside)}</p>
				<button class="main big" onclick={() => confirm('All drawers are back in?') && act('resume')}>All drawers are in: resume</button>
			{:else if view.state === 'paused'}
				{#if true}
					<h2>
						{#if checkDrawers.length}Look into drawer{checkDrawers.length > 1 ? 's' : ''} {checkDrawers.join(', ')}
						{:else if view.last?.full}Drawer {view.message.match(/drawer (\d+) is full/i)?.[1] ?? ''} is full
						{:else if view.last?.hold}The stack is not in the order the page built
						{:else if kind === 'nocard'}No card arrived
						{:else if kind === 'connected'}Connected again
						{:else}Take the card out{/if}
					</h2>
					<p class="steps">
						{#if checkDrawers.length}
							A card left at an unusual time. Check that it lies in drawer {checkDrawers[0]}, then press Resume.
						{:else}
							{#if kind === 'nocard'}
								No card lies on the platform, so there is none to take out. Look at the stack and between the rollers and the platform (the machine's words are below), put right what you find, then press Resume.
							{:else if kind === 'connected'}
								A card on the platform stays where it is.
							{:else if view.last?.hold}
								Nothing is wrong with this card and it stays on the platform. Read the text below and decide: start again with pass 1, or Resume.
							{:else if /LAY IT ASIDE/.test(view.message)}
								Take the card off the platform and LAY IT ASIDE: not back on the stack, it cannot be sorted and would only stop the machine again. Then press Resume.
							{:else if mode === 'setnum' && orderPass > 1}
								Take the card off the platform and lay it ASIDE (not back on the stack: in pass {orderPass} it would end out of place). Sort it in by hand at the end. Then press Resume.
							{:else}
								Take the card off the platform, put it back on the stack, then press Resume.
							{/if}
						{/if}
					</p>
					<p class="why">{ownerWords(view.message, aside)}</p>
					{#if view.offerCounted || /did not leave|was leaving|is gone from the platform/.test(view.message)}
						<!-- S2: the machine cannot say whether the card left. The owner says which it was; the page never guesses. -->
						<button class="main big" onclick={() => act('tookoff')}>{BUTTON_TOOK}</button>
						<button class="big" onclick={() => act('counted')}>{BUTTON_COUNT}</button>
					{:else}
						<button class="main big" onclick={() => act('resume')}>Resume</button>
					{/if}
					<p><button onclick={forget}>Forget this run</button></p>
				{/if}
			{:else if view.state === 'finished'}
				<h2>Finished</h2>
				<p>{finishedWords}</p>
				{#if view.aside}<p class="warn">{view.aside} card(s) were laid aside in this run: sort them in by hand (in a full order: after the last pass).</p>{/if}
				{#if view.listOn}
					<p class="note">
						Stack check against the pass before: {view.listOff ? 'switched off in this pass (the stack did not fit).' : 'in step.'}
						{view.listed} card(s) the reader was not sure of were taken because they were the expected card (marked in the log).
					</p>
				{/if}
				{#if mode === 'setnum' && orderPass === 1 && orderPlan && orderPlan.passes > 1 && sort.settings.rejectDrawer > 0 && tiles.some((t) => t.drawer === sort.settings.rejectDrawer && t.count > 0)}
					<div class="warn">
						<p>
							Reject drawer {sort.settings.rejectDrawer} holds {tiles.find((t) => t.drawer === sort.settings.rejectDrawer)?.count} card(s). In pass 1 the order of the cards does not matter yet, so this pile can go through pass 1 ONCE MORE now:
							leave all other drawers as they are (do NOT gather yet, do NOT press "All drawers emptied"), put the reject pile into the feeder, press "I emptied drawer {sort.settings.rejectDrawer}" and then "Start again" (pass 1, answer "no" when asked whether all drawers are empty).
							What is rejected again stays out and is sorted in by hand at the end. After pass 1 this is no longer possible.
						</p>
						<button onclick={() => emptied(sort.settings.rejectDrawer)}>I emptied drawer {sort.settings.rejectDrawer} (reject pile is in the feeder)</button>
					</div>
				{/if}
				{#if mode === 'setnum' && orderPass > 0 && orderPlan}
					<ol class="steps">
						{#each gathering(orderPlan, orderPass, sort.settings.rejectDrawer).steps as step (step)}<li>{step}</li>{/each}
					</ol>
				{/if}
				{#if mode === 'setnum' && orderPlan && orderPass === orderPlan.passes && fixed}
					<button
						onclick={() => {
							fixed = null;
							keepOrder();
						}}>The whole stack went through the last pass: the order is done (unlocks the sort settings)</button
					>
				{/if}
				{#each blockers as b (b)}<p class="why">{b}</p>{/each}
				<button class="main big" onclick={() => act('start')} disabled={blockers.length > 0}>Start again</button>
			{:else if view.state === 'idle' && view.boardPaused}
				<h2>The machine has a paused run</h2>
				<p class="steps">It was started before this page was loaded; its earlier cards are not in this page's list. Go on only if the sort settings below are the ones it was started with.</p>
				<button class="main big" onclick={() => takeOver(true)}>Go on with it</button>
				<button class="big" onclick={() => takeOver(false)}>Forget it</button>
			{:else if view.state === 'idle'}
				<h2>Ready</h2>
				{#if view.message}<p class="why">{ownerWords(view.message, aside)}</p>{/if}
				{#each blockers as b (b)}<p class="why">{b}</p>{/each}
				<button class="main big" onclick={() => act('start')} disabled={blockers.length > 0}>Start</button>
			{:else}
				<div class="now">
					<div class="drawer" class:reject={view.last?.kind === 'reject'}>{view.last?.sent || '–'}</div>
					<div>
						<div class="name">{view.last ? (view.last.name ?? view.last.code ?? (view.last.kind === 'reject' ? 'not read' : '')) : 'first card…'}</div>
						<div class="note">{view.last ? `card ${view.last.card} · ${view.last.reason}` : ''}</div>
						<div class="note">{view.state === 'looking' ? 'looking…' : view.state === 'moving' ? 'dropping…' : 'feeding…'}</div>
					</div>
				</div>
				<button class="main big" onclick={() => act('pause')}>Pause / take a drawer out</button>
				<button class="big" onclick={() => act('stop')}>Stop</button>
			{/if}
		</section>
	{/if}
	{#if error}<p class="bad">{error}</p>{/if}
	{#if view?.drift}<p class="bad">{view.drift}</p>{/if}
	{#each view?.doubts ?? [] as d (d.entry)}
		<div class="bad">
			<p><strong>Look into drawer {d.drawer} by hand:</strong> "{d.name}" (card {d.card}) was sent there and the machine never confirmed it. Nobody knows whether it fell. It is in no drawer count until you say.</p>
			<p class="note">{d.why}</p>
			{#if d.plan}<p class="note">Why drawer {d.drawer}: {d.plan}</p>{/if}
			<button onclick={() => settle(d.entry, true)}>It lies in drawer {d.drawer}: count it</button>
			<button onclick={() => settle(d.entry, false)}>It is not there</button>
		</div>
	{/each}
	{#each boardAhead as b (b.drawer)}
		<div class="warn">
			<p>Drawer {b.drawer}: the machine counts {b.board} cards since it was emptied, this page {b.page}. The machine stops filling a drawer at its own limit.</p>
			<button onclick={() => emptied(b.drawer)}>Drawer {b.drawer} is empty now</button>
			<button onclick={() => trustPage(b.drawer)}>{b.page} cards lie in it: tell the machine</button>
		</div>
	{/each}
	{#if storeError}<p class="bad">{storeError}</p>{/if}
	{#if view?.lastOther && !going}<p class="note">The machine says: {ownerWords(view.lastOther, aside)}</p>{/if}
	{#if going}<p class="warn">Never pull a drawer while the machine runs: there is no drawer sensor, the card would be lost. Press Pause first.</p>{/if}
	{#if connected && simSeed === null && linkKind !== 'mock' && eyes === 'pretend'}<p class="bad">PRETEND CAMERA: the drawers are random, nothing is read.</p>{/if}
	{#if connected && !twice}<p class="warn">"Two reads must agree" is off: one misread is enough for a wrong drawer.</p>{/if}

	<!-- svelte-ignore a11y_media_has_caption -->
	<div class="stage small" class:hidden={!camera} style:--ratio={camera ? camera.width / camera.height : 0.75}>
		<video bind:this={video} playsinline muted></video>
	</div>

	<h2>Drawers</h2>
	<div class="tiles">
		{#each tiles as t (t.drawer)}
			<button class="tile level{t.level}" class:open={open === t.drawer} class:reject={t.drawer === sort.settings.rejectDrawer} onclick={() => (open = open === t.drawer ? null : t.drawer)}>
				<span class="n">{t.drawer}</span>
				<span class="count">{t.count}{t.capacity ? ` / ${t.capacity}` : ''}</span>
				<span class="bar"><span style:width="{t.capacity ? Math.min(100, (t.count / t.capacity) * 100) : 0}%"></span></span>
				<span class="note">{t.drawer === sort.settings.rejectDrawer ? 'reject' : euro(t.value)}{t.level === 2 ? ' · FULL' : t.level === 1 ? ' · nearly full' : ''}</span>
			</button>
		{/each}
	</div>
	<p class="note">
		{inventory.drawers.flat().length} cards in the drawers, worth {euro(worth)} ({prices.source}).
		{#if view}Sorted {view.summary.sorted}, rejected {view.summary.rejected}, pauses {view.pauses}, flagged {view.summary.flagged}, the machine counts {view.boardCount},{view.linesLost ? ` ${view.linesLost} lines lost on the way,` : ''} one look {view.summary.lookMs} ms.{/if}
	</p>

	{#if open !== null}
		<h2>What is in drawer {open}</h2>
		{#if contents.length}
			<table>
				<thead><tr><th>Card</th><th class="num">Count</th><th class="num">Each</th><th class="num">Sum</th></tr></thead>
				<tbody>
					{#each contents as p (p.id || p.code || p.name)}
						<tr><td>{p.name} <span class="note">{p.code}</span></td><td class="num">{p.count}</td><td class="num">{p.price === null ? '–' : euro(p.price)}</td><td class="num">{euro(p.total)}</td></tr>
					{/each}
				</tbody>
			</table>
		{:else}
			<p class="note">Empty.</p>
		{/if}
		<div class="row"><button onclick={() => open !== null && emptied(open)} disabled={!contents.length}>I have emptied drawer {open}</button></div>
	{/if}

	<h2>Session log</h2>
	<div class="row">
		<button onclick={download} disabled={!inventory.log.length}>Save as CSV ({inventory.log.length} rows)</button>
		<button onclick={copyCsv} disabled={!inventory.log.length}>{copied ? 'Copied' : 'Copy'}</button>
		<button onclick={clearSession} disabled={!inventory.log.length}>Clear</button>
	</div>
	<table>
		<thead><tr><th>Time</th><th>Card</th><th class="num">Drawer</th><th class="num">Price</th><th class="num">Look</th></tr></thead>
		<tbody>
			{#each inventory.log.slice(-15).reverse() as r, i (inventory.log.length - i)}
				<tr>
					<td>{new Date(r.time).toLocaleTimeString()}</td>
					<td>{r.name || r.code || 'not read'}{#if r.check}{' · '}<span class="warn">check</span>{/if}</td>
					<td class="num" class:warn={r.kind !== 'sorted'}>{r.drawer}</td>
					<td class="num">{r.price === null ? '–' : euro(r.price)}</td>
					<td class="num">{Math.round(r.ms)} ms</td>
				</tr>
			{/each}
		</tbody>
	</table>

	{#if view}
		<details>
			<summary>Lines to and from the machine</summary>
			<pre>{view.log}</pre>
		</details>
	{/if}
</main>

<style>
	.row.centre {
		justify-content: center;
	}
	.big {
		font-size: 1.4rem;
		padding: 0.9rem 1.6rem;
		min-width: 9rem;
	}
	.status {
		margin: 0.8rem 0;
		padding: 1rem;
		border-radius: 0.6rem;
		background: color-mix(in srgb, currentColor 7%, transparent);
		text-align: center;
	}
	.status h2 {
		margin: 0 0 0.4rem;
		font-size: 2rem;
		line-height: 1.15;
	}
	.status.alarm {
		background: #ffd33d;
		color: #2b1d00;
	}
	.status .steps {
		font-size: 1.25rem;
		margin: 0.3rem 0;
	}
	.status .why {
		font-size: 0.9rem;
		white-space: pre-line;
	}
	.now {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1.2rem;
		text-align: left;
		margin-bottom: 0.8rem;
	}
	.now .drawer {
		font-size: 6rem;
		font-weight: 800;
		line-height: 1;
		min-width: 1.3em;
		text-align: center;
		color: #1a7f37;
		font-variant-numeric: tabular-nums;
	}
	.now .drawer.reject {
		color: #b35900;
	}
	.now .name {
		font-size: 1.5rem;
		font-weight: 600;
	}
	.stage.small {
		max-width: 14rem;
	}
	.tiles {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		gap: 0.4rem;
	}
	.tile {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 0.15rem;
		padding: 0.4rem 0.3rem !important;
		text-align: center;
		min-width: 0;
	}
	.tile .n {
		font-size: 1.6rem;
		font-weight: 800;
		line-height: 1;
	}
	.tile .count {
		font-variant-numeric: tabular-nums;
		font-size: 0.95rem;
	}
	.tile .note {
		font-size: 0.7rem;
	}
	.tile .bar {
		height: 0.35rem;
		background: color-mix(in srgb, currentColor 15%, transparent);
		border-radius: 1rem;
		overflow: hidden;
	}
	.tile .bar span {
		display: block;
		height: 100%;
		background: #1a7f37;
	}
	.tile.level1 {
		border-color: #b35900 !important;
		background: #fff3cd !important;
		color: #3d2f00 !important;
	}
	.tile.level1 .bar span {
		background: #b35900;
	}
	.tile.level2 {
		border-color: #c62828 !important;
		background: #ffd7d5 !important;
		color: #4a0d0a !important;
	}
	.tile.level2 .bar span {
		background: #c62828;
	}
	.tile.open {
		outline: 3px solid #1f6feb;
	}
	.tile.reject .n {
		opacity: 0.6;
	}
</style>
