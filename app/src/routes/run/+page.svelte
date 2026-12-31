<script lang="ts">
	import { onDestroy } from 'svelte';
	import { resolve } from '$app/paths';
	import '../../lib/pages.css';
	import Nav from '../../lib/Nav.svelte';
	import DrawerMap from '../../lib/ui/DrawerMap.svelte';
	import Stepper from '../../lib/ui/Stepper.svelte';
	import { cardById, cardByPrint, cards, familyMarks, twinCards, type Card } from '../../lib/cards';
	import type { PrintedCode } from '../../lib/code';
	import sample from '../../lib/data/prices.sample.json';
	import { ADDRESS_KEY, defaultKind, linkChoices, machineAddress, makeLink, readEnv, type LinkKind } from '../../lib/link/choose';
	import LinkAdvice from '../../lib/link/LinkAdvice.svelte';
	import type { MachineLink } from '../../lib/link/link';
	import { grab, loadModels, selfTestNote, setLight, setZoom, startCamera, stopCamera, usedEngine, type Camera } from '../../lib/reader/browser';
	import { readDock, readNameZone, type Turn } from '../../lib/reader/dock';
	import { nameWitness, secondOpinion, twinOpinion } from '../../lib/reader/name';
	import { singleOut } from '../../lib/reader/expect';
	import type { Line } from '../../lib/reader/reader';
	import { BUTTON_PLACE_NO, BUTTON_PLACE_YES, BUTTON_COUNT, BUTTON_NONE, BUTTON_TOOK, ownerWords, pauseKind } from '../../lib/run/words';
	import { running } from '../../lib/running.svelte';
	import { nextFrame } from '../../lib/reader/frames';
	import { checkTopView, topView } from '../../lib/reader/geometry';
	import { bookByHand, bookEntries, sameDrawer as sameDrawerOf, takeBackPast, type Pile } from '../../lib/run/booking';
	import { drawerContents, drawerStates, emptyDrawers, emptyInventory, isFull, toCsv, totalValue, undoEmptied, type Inventory, type LogRow } from '../../lib/run/inventory';
	import { cardsOf, expectedFor, forgetPass, moreWords, numberingLock, numberingMark, orderBegun, ownedIds, passSteps, pileCard, pileOrderFor, repeatWords, standingPass, type PileOrder } from '../../lib/run/orderrun';
	import { claimRun, type Claim } from '../../lib/run/tab';
	import { agreeingLook, defaultRun, SortRun, type Entry, type Look } from '../../lib/run/session';
	import { buildSim, type Sim } from '../../lib/run/simulate';
	import { sets } from '../../lib/cards';
	import { drawerInPass, gathering, goalOrder, places, planPasses } from '../../lib/sort/passes';
	import { MODES, planCard, problems, sortDrawers, type Mode, type Plan, type Prices } from '../../lib/sort/planner';
	import { dockFor, loadDock, loadOrder, loadOrderBook, loadRun, loadSort, saveOrder, saveOrderBook, saveRun, saveSort } from '../../lib/store';

	const prices = sample as Prices;
	const sort = loadSort();
	const setup = loadDock();
	// "?sim=7&cards=500": the whole page runs against the pretend machine with random faults.
	const query = new URLSearchParams(location.search);
	const simSeed = query.has('sim') ? Number(query.get('sim')) || 1 : null;
	// One tab owns the run (lib/run/tab.ts): any other tab of this page stores nothing and sends nothing.
	let owner = $state(simSeed !== null);
	let ownerKnown = $state(simSeed !== null);
	let claim: Claim | null = null;
	if (simSeed === null) {
		const every = (ms: number, tick: () => void) => {
			const t = setInterval(tick, ms);
			return () => clearInterval(t);
		};
		const locks = (navigator as Navigator & { locks?: LockManager }).locks ?? null;
		void claimRun({ locks, storage: localStorage, now: Date.now, every }, `${Date.now()}-${Math.random().toString(36).slice(2)}`, () => {
			owner = false;
			void disconnect();
		}).then((c) => {
			claim = c;
			owner = c.owner;
			ownerKnown = true;
		});
	}
	let mode = $state<Mode>(sort.mode);
	$effect(() => {
		const m = mode;
		if (owner) saveSort(m, sort.settings);
	});

	// Full order by set and number: pass 0 = not used (the tables of the sort page apply).
	const order = loadOrder(sets.map((x) => x.id));
	// M9: the pass and the other run settings outlive a reload; a pass back at 0 would sort by the tables.
	const kept = loadRun();
	let orderPass = $state(sort.mode === 'setnum' ? kept.orderPass : 0);
	let frozen = $state(order.frozen);
	let frozenFrom = $state(order.frozenFrom ?? 'log');
	/** What pass 1 of the order run under way was started with: must not change before the last pass. */
	let fixed = $state(order.fixed ?? null);
	const keepOrder = () => owner && saveOrder({ ...order, frozen: $state.snapshot(frozen), frozenFrom, fixed: $state.snapshot(fixed) });
	/** What each pass put into each drawer, card by card: the next pass's stack is known from it. */
	let orderBook = loadOrderBook();
	/** Bumped when the order book changes, so that what is drawn from it is drawn anew. */
	let bookBeat = $state(0);
	const pile: Pile = (drawer, id, put, opts) => {
		if (mode !== 'setnum' || orderPass < 1 || !fixed || !id || simSeed !== null || !owner) return;
		orderBook = pileCard(orderBook, fixed.at, orderPass, drawer, id, put, opts);
		saveOrderBook(orderBook);
		bookBeat++;
	};
	/** Pass 2 and later: the stack as the pass before built it, if the page saw all of that pass (lib/run/orderrun.ts). */
	const expectedNow = () => (mode === 'setnum' && simSeed === null ? expectedFor(orderBook, fixed?.at, orderPass, orderPlan) : { word: false, why: '' });
	/** The page stands at this pass and the book holds cards of it. */
	const begun = $derived.by(() => {
		void bookBeat;
		return cardsOf(orderBook, fixed?.at, orderPass) > 0;
	});
	/** Why the numbering may not be changed now ('' = it may): never under a running or paused pass, never after cards of this order went through one. */
	const numberLock = $derived.by(() => {
		void bookBeat;
		return numberingLock({ setnum: mode === 'setnum', running: view !== null && !['idle', 'finished'].includes(view.state), begun: orderBegun(orderBook, fixed?.at) });
	});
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
		if (numberLock) return void alert(numberLock);
		// (a twin logged as "one of 039 / 039a" counts with both printings)
		const own = ownedIds(inventory.log);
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
		if (numberLock) return void alert(numberLock);
		frozen = null;
		keepOrder();
		orderPass = 0;
	}

	let sim: Sim | null = null;

	// Which ways to the machine this browser has (an iPhone in Safari has neither Bluetooth nor a cable).
	const env = readEnv();
	const choices = linkChoices(env);
	let linkKind = $state<LinkKind>(simSeed === null ? defaultKind(env) : 'mock');
	/** The machine's Wi-Fi address as the owner typed it; kept on this phone. */
	let machineText = $state(localStorage.getItem(ADDRESS_KEY) ?? '');
	/** The chosen way cannot work here (or the address is not one): no Connect button that leads nowhere. */
	const noWay = $derived.by(() => {
		if (simSeed !== null) return '';
		const c = choices.find((x) => x.kind === linkKind);
		if (c && !c.usable) return `${c.label}: ${c.why}. Choose another way under "Machine", or see the note above.`;
		if (linkKind === 'ws') {
			if (!machineText.trim()) return "Type the machine's Wi-Fi address first.";
			if (!machineAddress(machineText, env).ok) return 'This address cannot be reached from this browser (see the note above).';
		}
		return '';
	});
	let eyes = $state<'camera' | 'pretend'>(setup && simSeed === null ? 'camera' : 'pretend');
	let count = $state(simSeed === null ? 0 : Number(query.get('cards')) || 500);
	let onFault = $state<'stop' | 'reject'>(kept.onFault);
	let twice = $state(kept.twice);
	let nameCheck = $state(kept.nameCheck);
	let strict = $state(kept.strict);
	$effect(() => {
		const setup = { onFault, twice, nameCheck, strict, orderPass, listWord: listWordOn };
		if (simSeed === null && owner) saveRun(setup);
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
			ask: run.ask,
			requested: run.requested,
			undoneDrawer: run.undoneDrawer,
			checked: run.checked,
			checkOpen: run.checkOpen,
			placeAsk: run.placeAsk,
			limitNote: run.limitNote,
			countsUnsure: run.countsUnsure,
			unsureDrawers: [...run.unsureDrawers],
			unsureRefused: run.unsureRefused,
			servoCalWait: run.servoCalWait,
			warning: run.warning,
			restartNote: run.restartNote,
			boardSetup: [...run.boardSetup],
			boardFullAt: run.boardDrawers ? [...run.boardDrawers.fullAt] : null,
			askToMs: run.askToMs,
			fullDrawer: run.fullDrawer,
			feederStopped: run.feederStopped,
			feederNoCard: run.feederNoCard,
			listWrong: [...run.listWrong],
			protoWaiting: run.protoWaiting && connected,
			askTo: run.askToProblem,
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
			proto: run.protoProblem,
			log: run.log.slice(-40).join('\n')
		};
	});
	const going = $derived(view !== null && ['feeding', 'looking', 'moving'].includes(view.state));
	/** The state in one word, with its own mark: read from a step away. */
	const chip = $derived.by((): { kind: string; word: string } => {
		if (!view) return { kind: 'idle', word: '' };
		if (view.linkLost || view.locked) return { kind: 'lost', word: view.linkLost ? 'NOT CONNECTED' : 'LOCKED' };
		if (view.pausing) return { kind: 'pause', word: 'PAUSING' };
		if (view.state === 'paused') return { kind: 'pause', word: 'PAUSED' };
		if (view.state === 'finished') return { kind: 'done', word: 'FINISHED' };
		if (view.state === 'idle') return { kind: 'idle', word: 'READY' };
		return { kind: 'run', word: 'RUNNING' };
	});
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
		if (simSeed !== null || !run || !owner) return;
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
	/** This tab changed the log since it was last stored. Nothing else is ever written (a tab that only looked must not overwrite a newer log). */
	let dirty = false;
	/** Characters of the stored log; a phone's store ends at about 2.5 (Safari) to 5 million. */
	let storedSize = $state(0);
	function writeInventory() {
		if (writeTimer) clearTimeout(writeTimer);
		writeTimer = null;
		if (simSeed !== null || !owner || !dirty) return;
		try {
			const text = JSON.stringify(inventory);
			localStorage.setItem(INVENTORY_KEY, text);
			storedSize = text.length;
			dirty = false;
			storeError = null;
		} catch (e) {
			storeError = `The session log could not be stored on this device (${e instanceof Error ? e.name : 'error'}). It is complete in this page: download the CSV before closing it.`;
		}
	}
	function keepInventory(now = false) {
		if (simSeed !== null) return;
		dirty = true;
		if (now || !run || !['feeding', 'looking', 'moving'].includes(run.state)) return writeInventory();
		writeTimer ??= setTimeout(writeInventory, 2000);
	}
	const onHide = () => document.visibilityState === 'hidden' && writeInventory();
	document.addEventListener('visibilitychange', onHide);
	const onLeave = () => {
		writeInventory();
		claim?.release();
	};
	window.addEventListener('pagehide', onLeave);
	const capacity = $derived(simSeed === null ? sort.settings.capacity : new Array<number>(10).fill(0));
	const tiles = $derived(drawerStates(inventory, capacity));
	const worth = $derived(totalValue(inventory));
	let open = $state<number | null>(null);
	const contents = $derived(open === null ? [] : drawerContents(inventory, open));
	let copied = $state(false);

	/** Cards the board has confirmed go into the inventory, once each. */
	let booked = new Map<Entry, LogRow>();
	const priceOf = (id: string) => prices.eur[id] ?? null;
	function book() {
		if (!run) return;
		// (a count taken back for a card of a run that is already put away: its row leaves that run's list)
		let changed = false;
		for (const e of run.pastBack) if (e.undone && takeBackPast(e, booked, inventory, pile)) changed = true;
		if (bookEntries(run.entries, booked, inventory, priceOf, pile) || changed) keepInventory();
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
	// The board counts the cards per drawer too and takes none above its limit (98 of 100). The owner's
	// word "emptied" goes to both. If it could not be sent (no connection), it is owed and sent with
	// the next comparison of the counts.
	let owed = new Set<number>();
	/** Drawers where the machine counts more cards than this page, and nobody said they were emptied. */
	let boardAhead = $state<{ drawer: number; board: number; page: number }[]>([]);
	/** The last "emptied" tap can be taken back for 10 s: one mis-tap must not lose the counts (review 6, finding 6). */
	let undo = $state<{ label: string; back: () => void } | null>(null);
	let undoTimer: ReturnType<typeof setTimeout> | null = null;
	const UNDO_MS = 10_000;
	function emptiedSome(drawers: number[]) {
		const had = drawers.map((d) => inventory.drawers[d].length);
		const board = drawers.map((d) => run?.boardDrawers?.fill[d] ?? null);
		const aheadBefore = boardAhead;
		const taken = emptyDrawers(inventory, drawers);
		keepInventory(true);
		boardAhead = boardAhead.filter((b) => !drawers.includes(b.drawer));
		void tellEmptied(drawers.length === 10 ? 'all' : drawers[0]);
		const cards = had.reduce((n, c) => n + c, 0);
		if (undoTimer) clearTimeout(undoTimer);
		undo = {
			label: drawers.length === 10 ? `All drawer counts set to 0 (${cards} cards).` : `Drawer ${drawers[0]} set to 0 (it held ${cards}).`,
			back: () => {
				undoEmptied(inventory, taken);
				keepInventory(true);
				boardAhead = aheadBefore;
				// The board gets its own number back (or the page's, if it never said one).
				drawers.forEach((d, i) => {
					// (the page's own count if the board's last word is older than the cards that fell since)
					const n = Math.max(board[i] ?? 0, had[i]);
					owed.delete(d);
					if (n > 0) void run?.setDrawer(d, n);
				});
				undo = null;
			}
		};
		undoTimer = setTimeout(() => (undo = null), UNDO_MS);
	}
	const emptied = (drawer: number) => emptiedSome([drawer]);
	const emptiedAll = () => emptiedSome([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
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
			// An "emptied" is owed (the owner's own word, said without a connection): the page's book is sent.
			// The board counts FEWER cards than this page (it has forgotten, or lost power in a run): nothing is sent by
			// itself (firmware review 6: a count sent silently would end the board's "counts unsure" guard); the owner
			// sees both numbers and says which is right.
			if (owed.has(d) && fill[d] !== page) void run.setDrawer(d, page);
			else if (fill[d] !== page) ahead.push({ drawer: d, board: fill[d], page });
			owed.delete(d);
		}
		boardAhead = ahead;
	}
	/** The owner says the page's number is right for that drawer. */
	function trustPage(drawer: number) {
		void run?.setDrawer(drawer, inventory.drawers[drawer].length);
		boardAhead = boardAhead.filter((b) => b.drawer !== drawer);
	}
	/** After a power cut the board sorts nothing until the drawers are named. The owner's word, then the start once more. */
	let unsureBusy = $state(false);
	async function nameUnsure(emptiedThem: boolean) {
		if (!run || unsureBusy) return;
		unsureBusy = true;
		try {
			const again = run.unsureRefused;
			const unsure = run.unsureDrawers.length ? [...run.unsureDrawers] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
			let ok: boolean;
			if (emptiedThem) {
				emptyDrawers(inventory, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
				keepInventory(true);
				ok = await run.nameUnsure(null);
			} else ok = await run.nameUnsure(inventory.drawers.map((d) => d?.length ?? 0));
			if (!ok) return;
			for (const d of emptiedThem ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : unsure) owed.delete(d);
			boardAhead = boardAhead.filter((b) => !(emptiedThem || unsure.includes(b.drawer)));
			if (again && run.state === 'idle') await start(emptiedThem ? undefined : 'keep');
		} finally {
			unsureBusy = false;
		}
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
	let lastRead: { pic: ImageData; turn: Turn | null; weakest: number; id: string } | null = null;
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
		// Strict judges the weakest character over ALL looks of this card that named it, not the last look only.
		if (card) lastRead = { pic, turn: found.turn, weakest: lastRead?.id === card.id ? Math.min(lastRead.weakest, found.weakest) : found.weakest, id: card.id };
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
	/** Every twin of the card goes to the same drawer and, in a full order, to the same place (lib/run/booking.ts). */
	const sameDrawer = (card: Card) => sameDrawerOf(card, planFor, mode === 'setnum' && orderPass > 0);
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
				let address = '';
				if (linkKind === 'ws') {
					const checked = machineAddress(machineText, env);
					if (!checked.ok) throw new Error(checked.error);
					address = checked.url;
					localStorage.setItem(ADDRESS_KEY, machineText.trim());
				}
				link = makeLink(linkKind, address);
				const once = () => (eyes === 'camera' ? cameraLook() : pretendLook());
				run = new SortRun(
					link,
					{
						// M10: `wanted` ends a look whose card is gone or whose time is up.
						look: async (wanted) => {
							lastSeen = null;
							lastRead = null;
							return lastWord(await (twice ? agreeingLook(once, 8, undefined, wanted) : once()), wanted);
						},
						witness: listWord,
						pileCheck: (id) => pileNow?.see(id) ?? false,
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
		window.removeEventListener('pagehide', onLeave);
		claim?.release();
		document.removeEventListener('visibilitychange', onVisible);
		void disconnect();
	});

	/** Reasons not to start. Empty = fine. */
	const blockers = $derived.by(() => {
		const out: string[] = [];
		// Page and board must speak the same wording of the lines (the phone may hold an older copy of this page).
		if (view?.proto) out.push(view.proto);
		else if (view?.protoWaiting) out.push('Asking the machine which wording of the lines it speaks… (Start is free as soon as it has answered.)');
		if (view?.askTo) out.push(view.askTo);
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
		if (mode === 'setnum' && orderPass > 1 && !frozen) out.push(`Pass ${orderPass} needs the numbering that pass 1 fixed, and none is stored. Begin a new full order with pass 1.`);
		// Changing which drawers sort, or how the piles are fed, between passes breaks the order (plancheck).
		if (mode === 'setnum' && orderPass > 1 && fixed && (fixed.reject !== sort.settings.rejectDrawer || fixed.reversing !== order.reversing))
			out.push(
				`This full order was started (pass 1) with reject drawer ${fixed.reject || 'none'} and piles ${fixed.reversing ? 'turned over' : 'not turned over'}. Now the sort page says reject drawer ${sort.settings.rejectDrawer || 'none'} and piles ${order.reversing ? 'turned over' : 'not turned over'}. Between passes that breaks the order: set it back on the sort page, or start again with pass 1.`
			);
		if (mode === 'setnum' && orderPass >= 1 && fixed?.mark && (orderPass > 1 || begun) && fixed.mark !== numberingMark(frozen))
			out.push('The numbering of the cards is not the one pass 1 of this full order was started with, so the piles would not join into the order. Begin a new full order with pass 1 (all cards through pass 1 again).');
		if (mode === 'setnum' && orderPlan && orderPass > orderPlan.passes) out.push(`The plan has only ${orderPlan.passes} passes, the page stands at pass ${orderPass}: begin a new full order.`);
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
	/** After "left at an unusual time": the owner found the counted card in a neighbour drawer. The log follows, then the run goes on. */
	async function foundIn(drawer: number) {
		const entry = run?.checked;
		if (!run || !entry) return;
		if (!confirm(`The card lies in drawer ${drawer}, not in drawer ${entry.doneSlot}? The list and the machine's drawer counts are corrected.`)) return;
		await run.foundIn(entry, drawer);
		beat++;
		await act('resume');
	}
	/** The same on a board that does not count that card before its pause (firmware 51cef40): counted now, listed in the drawer it lies in. */
	/** The board's question after a corner sensor read something in a pause: did a card come out of a drawer mouth or the pipe? */
	async function place(tookOut: boolean) {
		if (!run || !run.placeAsk) return;
		await run.answerPlace(tookOut);
		beat++;
	}
	/** The machine's own limit of one drawer (cap1 .. cap10): changed and saved on the machine. Not while cards are sorted. */
	let limitDrawer = $state(1);
	let limitCards = $state(6);
	async function setLimit() {
		if (!run) return;
		await run.setLimit(limitDrawer, limitCards);
		beat++;
	}
	async function countedIn(drawer: number) {
		if (!run || run.checkOpen === null) return;
		if (!confirm(`The card lies in drawer ${drawer}, not in drawer ${run.checkOpen}? It is counted and listed in drawer ${drawer}.`)) return;
		await run.countElsewhere(drawer);
		beat++;
	}
	/** At "The feeder stopped": the owner says the stack is empty. The run ends as finished. */
	async function feederEmpty() {
		if (!run) return;
		await run.finish();
		beat++;
	}
	async function forget() {
		if (!run || !confirm('Forget this run on the machine? The drawer counts stay.')) return;
		await run.drop();
	}
	/** A card sent to a drawer when the board restarted: the owner has looked. */
	function settle(entry: Entry, fell: boolean) {
		if (!run) return;
		run.settleDoubt(entry, fell);
		// Into the log and into the order book (the pile holds the card, so the next pass's list must too).
		if (fell && bookByHand(entry, booked, inventory, priceOf, pile)) keepInventory(true);
		beat++;
	}
	/** A run stands paused on the board that this page did not start (the page was loaded anew). */
	async function takeOver(goOn: boolean) {
		if (!run) return;
		// The owner's settings, not the defaults (the pass decides "lay aside" or "back on the stack").
		if (simSeed === null) run.settings = { ...defaultRun, count, onFault, rejectDrawer: sort.settings.rejectDrawer, orderPass: mode === 'setnum' ? orderPass : 0 };
		run.adopt();
		if (!goOn) await run.drop();
	}

	/** "Are all drawers empty?" is asked on the page with two named buttons, never as OK / Cancel (review 6, finding 6). */
	let askEmpty = $state<{ lying: number; onBoard: number } | null>(null);
	/** Pass 2+: the check of the first cards that needs no book (lib/run/orderrun.ts PileOrder). */
	let pileNow: PileOrder | null = null;
	let listWordOn = $state(kept.listWord);
	/** A new full order: what pass 1 is started with is fixed, and the book of an order before is dropped. Only ever on the owner's word. */
	function beginOrder() {
		fixed = { reject: sort.settings.rejectDrawer, reversing: order.reversing, at: Date.now() };
		orderBook = { at: fixed.at, passes: {} };
		saveOrderBook(orderBook);
		keepOrder();
		bookBeat++;
	}
	async function start(answer?: 'keep' | 'empty') {
		if (!run || blockers.length) return;
		error = null;
		try {
			// Asked, never assumed: only the owner knows whether the drawers were emptied.
			const lying = inventory.drawers.reduce((n, d) => n + d.length, 0);
			const onBoard = run.boardDrawers?.fill.reduce((n, c) => n + c, 0) ?? 0;
			if (simSeed === null && answer === undefined && (lying > 0 || onBoard > 0)) {
				askEmpty = { lying, onBoard };
				return;
			}
			askEmpty = null;
			if (answer === 'empty') emptiedAll();
			if (simSeed === null) run.settings = { ...defaultRun, count, onFault, rejectDrawer: sort.settings.rejectDrawer, orderPass: mode === 'setnum' ? orderPass : 0 };
			if (mode === 'setnum' && orderPass === 1 && !frozen) freezeList();
			pileNow = null;
			if (mode === 'setnum' && orderPass >= 1 && simSeed === null) {
				// (never because the drawer counts happen to be 0: 3,000 cards are several feeder loads of pass 1)
				if (!fixed) beginOrder();
				// The numbering this order is built on, noted at the first start of pass 1.
				if (fixed && orderPass === 1 && !orderBegun(orderBook, fixed.at)) {
					fixed = { ...fixed, mark: numberingMark(frozen) };
					keepOrder();
				}
				// Both stack checks need real reads: the pretend camera names random cards, it would only raise false alarms.
				const stack = eyes === 'camera' ? expectedNow() : { word: false, why: '' };
				run.settings = { ...run.settings, expected: 'list' in stack ? stack.list : undefined, listWord: listWordOn && stack.word };
				if (eyes === 'camera' && orderPlan && orderPlaces) pileNow = pileOrderFor(orderPlan, orderPlaces, orderPass);
			}
			booked = new Map();
			await run.start();
		} catch (e) {
			error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
		}
	}
	/** What can be started next in a full order; the page keeps the pass number, the owner never picks it. */
	const steps = $derived(mode === 'setnum' && orderPass > 0 && orderPlan ? passSteps(orderPass, orderPlan.passes, begun) : null);
	const stackNote = $derived.by(() => {
		void bookBeat;
		return mode === 'setnum' && orderPass > 1 && simSeed === null ? expectedFor(orderBook, fixed?.at, orderPass, orderPlan).why : '';
	});
	function startPass(pass: number) {
		orderPass = pass;
		void start();
	}
	function moreCards() {
		if (confirm(moreWords(orderPass))) void start();
	}
	function repeatPass() {
		const words = repeatWords(orderPass, order.reversing);
		if (!words.ok) return alert(words.text);
		if (!confirm(words.text)) return;
		orderBook = forgetPass(orderBook, fixed?.at, orderPass);
		saveOrderBook(orderBook);
		bookBeat++;
		void start();
	}
	function newOrder() {
		if (!confirm('Begin a new full order with pass 1?\n\nOnly if ALL cards go through pass 1 again. The page forgets what it noted for the passes of the order under way.')) return;
		beginOrder();
		orderPass = 1;
	}
	/** "By the tables" or "in passes"; coming back to the passes, the page stands where its book stands. */
	function setPasses(on: boolean) {
		orderPass = on ? standingPass(orderBook, fixed?.at) : 0;
	}

	async function act(what: 'start' | 'stop' | 'resume' | 'counted' | 'tookoff' | 'pause') {
		if (!run) return;
		if (what === 'start') return start();
		error = null;
		try {
			if (what === 'stop') await run.stop();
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

	{#if ownerKnown && !owner}
		<div class="bad">
			<p><strong>The run is open in another tab.</strong> This tab stores nothing and sends nothing to the machine, so that the two cannot overwrite each other's session log. Go on in the other tab, or close it and press the button.</p>
			<button onclick={() => location.reload()}>The other tab is closed: use this one</button>
		</div>
	{/if}
	{#if undo}
		<div class="undo" role="status">
			<span>{undo.label}</span>
			<button class="main" onclick={() => undo?.back()}>Undo</button>
		</div>
	{/if}
	{#if askEmpty}
		<section class="status alarm" role="group" aria-label="Are the drawers empty?">
			<h2>Are the drawers empty?</h2>
			<p class="steps">The counts say {askEmpty.lying} card(s) lie in the drawers (this page) and {askEmpty.onBoard} (the machine). A count set to 0 over a drawer that still holds cards lets the drawer overflow.</p>
			<button class="main big" onclick={() => start('keep')}>Cards still lie in the drawers: keep the counts</button>
			<button class="big" onclick={() => start('empty')}>All drawers are empty: set the counts to 0</button>
			<p><button onclick={() => (askEmpty = null)}>Do not start</button></p>
		</section>
	{/if}

	{#if !connected && owner}
		<p>
			The machine feeds a card and says "card ready". This page looks at it, picks the drawer from
			the <a href={resolve('/sort')}>sort tables</a> and answers.
		</p>
		<div class="row">
			<label>
				Machine
				<select bind:value={linkKind} disabled={simSeed !== null}>
					<!-- Wi-Fi is listed only where the browser can open such a line at all. -->
					{#each choices.filter((c) => c.kind !== 'ws' || c.usable) as c (c.kind)}
						<option value={c.kind} disabled={!c.usable}>{c.label}{c.usable ? '' : `: ${c.why}`}</option>
					{/each}
				</select>
			</label>
			{#if linkKind === 'ws'}
				<label>
					Machine's Wi-Fi address
					<input type="text" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" size="18" bind:value={machineText} placeholder="192.168.4.1 or a name" />
				</label>
			{/if}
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
			{#if simSeed === null}<LinkAdvice kind={linkKind} address={machineText} {env} />{/if}
			{#if noWay}<p class="why">{noWay}</p>{/if}
			<button class="main big" onclick={connect} disabled={busy || noWay !== ''}>{busy ? 'Connecting…' : 'Connect'}</button>
		</div>
	{/if}

	{#snippet startButtons(plain: string)}
		{#if steps}
			<!-- Full order: one button for what comes next; the pass number is the page's. -->
			{#if stackNote}<p class="warn">{stackNote}</p>{/if}
			{#if steps.complete}
				<p class="good">Pass {orderPass} was the last pass: when the whole stack went through it, the order is complete.</p>
			{:else}
				<button class="main big" onclick={() => startPass(steps.next)} disabled={blockers.length > 0}>{steps.label}</button>
			{/if}
			{#if steps.more}
				<button class="big" onclick={moreCards} disabled={blockers.length > 0}>More cards of pass {steps.more}</button>
			{/if}
			<details class="odd">
				<summary>A pass went wrong</summary>
				<p class="note">The page keeps count of the passes. Only if the stack and the page no longer fit:</p>
				<button class="danger" onclick={repeatPass} disabled={blockers.length > 0}>Repeat pass {orderPass} from its beginning</button>
				<button class="danger" onclick={newOrder}>Begin a new full order (pass 1)</button>
			</details>
		{:else}
			<button class="main big" onclick={() => act('start')} disabled={blockers.length > 0}>{plain}</button>
		{/if}
	{/snippet}

	{#if view && !askEmpty}
		<!-- The part to read from a step away. -->
		<section class="status {view.state}" class:alarm={view.state === 'paused' || view.linkLost || view.locked} aria-live="polite">
			<p class="chip {chip.kind}"><span class="mark" aria-hidden="true"></span>{chip.word}</p>
			{#if steps && orderPlan}
				<Stepper passes={orderPlan.passes} pass={orderPass} state={going ? 'running' : view.state === 'paused' ? 'paused' : view.state === 'finished' || begun ? 'done' : 'ready'} />
			{/if}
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
			{:else if view.state === 'paused' && (view.requested || view.fullDrawer !== null)}
				<h2>{view.fullDrawer !== null ? `Drawer ${view.fullDrawer} is full` : 'Paused: drawers may come out now'}</h2>
				{#if mode === 'setnum' && orderPass > 0}
					<p class="warn">FULL ORDER: KEEP the pile you take out, without shuffling, and remember its drawer. It is the EARLIER part of that drawer: at gathering it goes UNDER the cards that fall into the drawer afterwards{order.reversing ? ' (join the parts first, then turn the whole pile over)' : ''}.</p>
				{/if}
				<p class="steps">Take the drawer out, empty it, push it back in, and say which one. {view.message.includes('Take the card off the platform') ? 'Take the card off the platform and put it back on the stack.' : 'A card on the platform stays there.'} Resume only when every drawer is back.</p>
				<div class="row centre">
					{#each tiles.filter((t) => t.count > 0 || t.drawer === view?.fullDrawer) as t (t.drawer)}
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
						{:else if view.ask === 'unknown' && view.undoneDrawer !== null}Did a card fall back?
						{:else if view.ask === 'unknown'}Is the card still on the platform?
						{:else if view.feederStopped}The feeder stopped: is the stack empty?
						{:else if kind === 'nocard'}No card arrived
						{:else if kind === 'connected'}Connected again
						{:else}Take the card out{/if}
					</h2>
					<p class="steps">
						{#if view.placeAsk}
							A corner sensor of the machine read something during this pause: card {view.placeAsk.card} coming back out of its drawer, or only a hand. The machine cannot tell which, so it asks you.
							{#if view.placeAsk.afterRun}Did you take a card off the PLATFORM, out of a DRAWER MOUTH or out of the PIPE since the run ended? Then it was card {view.placeAsk.card}.{:else}Did you take a card out of a DRAWER MOUTH or out of the PIPE (look in from above)?{/if} If not, press the first button: the card stays counted{view.placeAsk.drawer ? ` in drawer ${view.placeAsk.drawer}` : ''}.
							If you did, {aside ? 'lay it ASIDE (not back on the stack)' : 'put it back on the stack'} and press the second button: its count is taken back.
						{:else if checkDrawers.length && view.checkOpen !== null}
							A card left the platform at an unusual time and is NOT counted yet. Look at the platform, into the drawer mouths, into the pipe (from above) and into drawer{checkDrawers.length > 1 ? 's' : ''} {checkDrawers.join(', ')}.
							If you find it outside the drawers: take it out, {aside ? 'lay it ASIDE (not back on the stack)' : 'put it back on the stack'}, and press the first button.
							If it lies in drawer {view.checkOpen}: press the second button. If it lies in a neighbour drawer: press that drawer's button.
						{:else if checkDrawers.length}
							A card left at an unusual time. Check that it lies in drawer {checkDrawers[0]}, then press Resume.
						{:else}
							{#if view.ask === 'unknown' && view.undoneDrawer !== null}
								The machine had counted a card in drawer {view.undoneDrawer}, then a sensor read a card again after the drop, and it took that count back.
								Look into the pipe and at the platform. If a card lies there: take it out, {aside ? 'lay it ASIDE (not back on the stack)' : 'put it back on the stack'}, and press the first button.
								If nothing lies there, the card is in drawer {view.undoneDrawer}: press the second button; if the machine then asks, press "{BUTTON_COUNT}", otherwise the card is listed in red below with a button to count it.
							{:else if view.ask === 'unknown'}
								The machine lost sight of the card it was sending to its drawer. Look at the platform.
								If the card lies there: take it off, {aside ? 'lay it ASIDE (not back on the stack)' : 'put it back on the stack'}, and press the first button.
								If the platform is empty: press the second button. The card is then listed in red below, with the drawers to look into.
							{:else if view.feederStopped}
								The machine cannot tell an empty stack from a card that did not get under the gate{view.feederNoCard ? ' (its feeder said: no card reached its first sensor)' : ''}.
								If the feeder is empty, the run is over: press the first button.
								If cards are left: look at the stack and between the rollers and the platform, put right what you find, then press Resume.
							{:else if kind === 'nocard'}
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
					{#if view.placeAsk}
						<!-- firmware review 5: a corner sensor read something in the pause (a card coming back, or a hand). Only the owner knows. -->
						<p class="note">Card {view.placeAsk.card}{view.placeAsk.drawer ? ` is counted in drawer ${view.placeAsk.drawer}` : ''}. {view.placeAsk.afterRun ? 'The run had ended, so no other card was in work: a card you took out anywhere is this one.' : 'A card you took off the platform or out of the rollers is not meant: only one from a drawer mouth or the pipe.'}</p>
						<button class="main big" onclick={() => place(false)}>{BUTTON_PLACE_NO}</button>
						<button class="big" onclick={() => place(true)}>{BUTTON_PLACE_YES}</button>
					{:else if view.ask === 'leaving'}
						<!-- S2: the machine cannot say whether the card left. The owner says which it was; the page never guesses. -->
						<button class="main big" onclick={() => act('tookoff')}>{BUTTON_TOOK}</button>
						<button class="big" onclick={() => act('counted')}>{BUTTON_COUNT}</button>
						{#if checkDrawers.length && view.checkOpen !== null}
							<!-- firmware 51cef40: not counted before the pause; found in a neighbour drawer -->
							{#each checkDrawers.map(Number).filter((d) => d !== view?.checkOpen) as d (d)}
								<button class="big" onclick={() => countedIn(d)}>It lies in drawer {d}: count it there</button>
							{/each}
						{/if}
					{:else if view.ask === 'unknown'}
						<!-- Review 6, finding 1: no sensor sees the card that was sent. Only the owner knows whether it was still there. -->
						<button class="main big" onclick={() => act('tookoff')}>{BUTTON_TOOK}</button>
						<button class="big" onclick={() => act('resume')}>{BUTTON_NONE}</button>
					{:else if checkDrawers.length && view.checked}
						<!-- Review item 4: counted in one drawer, found in the neighbour. -->
						<button class="main big" onclick={() => act('resume')}>It lies in drawer {view.checked.doneSlot}: resume</button>
						{#each checkDrawers.map(Number).filter((d) => d !== view?.checked?.doneSlot) as d (d)}
							<button class="big" onclick={() => foundIn(d)}>It lies in drawer {d}</button>
						{/each}
					{:else if view.feederStopped && !view.linkLost}
						<button class="main big" onclick={feederEmpty}>The feeder is empty: finished</button>
						<button class="big" onclick={() => act('resume')}>Cards are left: resume</button>
					{:else}
						<button class="main big" onclick={() => act('resume')}>Resume</button>
					{/if}
					<p class="apart"><button class="danger" onclick={forget}>Forget this run</button></p>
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
							leave all other drawers as they are (do NOT gather yet, do NOT press "All drawers emptied"), put the reject pile into the feeder, press "I emptied drawer {sort.settings.rejectDrawer}" and then "More cards of pass 1" (answer "Cards still lie in the drawers" when asked).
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
				{@render startButtons('Start again')}
			{:else if view.state === 'idle' && view.boardPaused}
				<h2>The machine has a paused run</h2>
				<p class="steps">It was started before this page was loaded; its earlier cards are not in this page's list. Go on only if the sort settings below are the ones it was started with.</p>
				<button class="main big" onclick={() => takeOver(true)}>Go on with it</button>
				<button class="big" onclick={() => takeOver(false)}>Forget it</button>
			{:else if view.state === 'idle'}
				<h2>Ready</h2>
				{#if view.message}<p class="why">{ownerWords(view.message, aside)}</p>{/if}
				{#each blockers as b (b)}<p class="why">{b}</p>{/each}
				{@render startButtons('Start')}
			{:else}
				<div class="now">
					<div class="drawer" class:reject={view.last?.kind === 'reject'}>
						<span class="label">drawer</span>
						{view.last?.sent || '–'}
					</div>
					<div class="what">
						<div class="name">{view.last ? (view.last.name ?? view.last.code ?? (view.last.kind === 'reject' ? 'not read' : '')) : 'first card…'}</div>
						<div class="note">{view.last ? `card ${view.last.card} · ${view.last.reason}` : ''}</div>
						<div class="note">{view.state === 'looking' ? 'looking…' : view.state === 'moving' ? 'dropping…' : 'feeding…'}</div>
					</div>
				</div>
				<div class="tally" aria-label="This run so far">
					<span><b>{view.summary.sorted + view.summary.rejected}</b>{count > 0 ? ` of ${count}` : ''} cards</span>
					<span><b>{view.summary.rejected}</b> rejected</span>
					<span><b>{view.doubts.length}</b> to look for</span>
				</div>
				<div class="actions">
					<button class="main big" onclick={() => act('pause')}>Pause / take a drawer out</button>
					<button class="big" onclick={() => act('stop')}>Stop</button>
				</div>
			{/if}
		</section>
	{/if}
	{#if error}<p class="bad">{error}</p>{/if}
	{#if view?.drift}<p class="bad">{view.drift}</p>{/if}
	{#each view?.listWrong ?? [] as w (w)}<p class="bad">{w}</p>{/each}
	{#if view?.doubts.length}<h2 class="redhead"><span aria-hidden="true">!</span> Look by hand: {view.doubts.length} card{view.doubts.length === 1 ? '' : 's'}</h2>{/if}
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
			<p>Drawer {b.drawer}: the machine counts {b.board} cards since it was emptied, this page {b.page}. {b.board < b.page ? 'The machine may have forgotten cards (it was switched off): the drawer could overflow.' : 'The machine stops filling a drawer at its own limit.'}</p>
			<button onclick={() => emptied(b.drawer)}>Drawer {b.drawer} is empty now</button>
			<button onclick={() => trustPage(b.drawer)}>{b.page} cards lie in it: tell the machine</button>
		</div>
	{/each}
	{#if storeError}<p class="bad">{storeError}</p>{/if}
	{#if storedSize > 1_500_000}
		<p class="warn">The session log is large ({inventory.log.length} rows, {(storedSize / 1e6).toFixed(1)} million characters; a phone stores about 2.5 million on an iPhone and 5 million elsewhere). Save it as CSV and forget the session log before the next long run.</p>
	{/if}
	{#if view?.countsUnsure}
		<div class="warn">
			<p>The machine lost power before a run had ended: its drawer counts may be too LOW, a drawer could overflow, so it sorts nothing until you have told it what lies in {view.unsureDrawers.length && view.unsureDrawers.length < 10 ? `drawer ${view.unsureDrawers.join(', ')}` : 'the drawers'}. Either empty all drawers, or check the counts below against the drawers.</p>
			<button disabled={!connected || unsureBusy} onclick={() => nameUnsure(true)}>I emptied all pockets</button>
			<button disabled={!connected || unsureBusy} onclick={() => nameUnsure(false)}>These counts are right: tell the machine ({(view.unsureDrawers.length ? view.unsureDrawers : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).map((d) => `drawer ${d}: ${inventory.drawers[d].length}`).join(', ')})</button>
			{#if view.unsureRefused}<p>Sorting starts again by itself after your answer.</p>{/if}
		</div>
	{/if}
	{#if view?.servoCalWait}
		<p class="warn">The machine's servo test (typed at its own console) waits: drawer {view.servoCalWait.drawer} holds {view.servoCalWait.cards} cards, its limit. Empty drawers 1 and 6 (5 and 10 too) and press "All drawers emptied": the test goes on by itself 3 seconds later. Nothing is wrong.</p>
	{/if}
	{#if view?.warning}
		<p class="bad">The machine's far reading is switched off (far_chk 0): it does NOT notice a card that hangs in a slot mouth or lies in the pipe. Look into the pipe yourself after every pause. It is switched on again at the machine's own console (cable): set far_chk 1.</p>
	{/if}
	{#if view?.restartNote}
		<p class="warn">The machine restarted during a single drop that was typed at its own console; that card is in no count of this page. The machine says: {view.restartNote}</p>
	{/if}
	{#if view?.lastOther && !going}<p class="note">The machine says: {ownerWords(view.lastOther, aside)}</p>{/if}
	{#if going}<p class="warn">Never pull a drawer while the machine runs: there is no drawer sensor, the card would be lost. Press Pause first.</p>{/if}
	{#if connected && simSeed === null && linkKind !== 'mock' && eyes === 'pretend'}<p class="bad">PRETEND CAMERA: the drawers are random, nothing is read.</p>{/if}
	{#if connected && !twice}<p class="warn">"Two reads must agree" is off: one misread is enough for a wrong drawer.</p>{/if}

	<!-- svelte-ignore a11y_media_has_caption -->
	<div class="stage small" class:hidden={!camera} style:--ratio={camera ? camera.width / camera.height : 0.75}>
		<video bind:this={video} playsinline muted></video>
	</div>

	<h2>Drawers <span class="sub">seen from the phone's side, looking towards the feeder</span></h2>
	<DrawerMap {tiles} reject={sort.settings.rejectDrawer} bind:open now={going ? (view?.last?.sent ?? 0) : 0} money={euro} />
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

	{#if connected && !going}
		<h2>Settings</h2>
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
					<!-- The page keeps the pass number (review 6, finding 5): it is never picked from a list. -->
					<select value={orderPass > 0 ? 'passes' : 'tables'} onchange={(e) => setPasses(e.currentTarget.value === 'passes')} disabled={midRun}>
						<option value="tables">by the tables of the sort page</option>
						<option value="passes">full order in {orderPlan.passes} passes{orderPass > 0 ? `: at pass ${orderPass}` : ''}</option>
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
				{#if mode === 'setnum' && orderPass > 1}
					<label><input type="checkbox" bind:checked={listWordOn} /> Pass 2+: take a card the reader is not sure of when it is the card the stack list expects (off: it goes to the reject drawer)</label>
				{/if}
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
					<button onclick={unfreeze} disabled={orderPass > 1 || numberLock !== ''}>Number the whole list again</button>
				{:else}
					<button onclick={freeze} disabled={orderPass > 1 || numberLock !== '' || !inventory.log.length}>Number only the cards of the session log (before pass 1)</button>
				{/if}
				<button onclick={emptiedAll}>All drawers emptied</button>
			</div>
			{#if numberLock}<p class="note">{numberLock}</p>{/if}
		{/if}
	{/if}

	{#if view && connected && (view.boardSetup.length || tiles.some((t) => t.capacity))}
		<details class="odd">
			<summary>The machine's set-up (read only)</summary>
			<ul class="note">
				{#each view.boardSetup as l (l)}<li>{l}</li>{/each}
				<li>It waits {(view.askToMs / 1000).toFixed(1)} s for the drawer of a card (ask_to_ms).</li>
				<li>Full at: {tiles.map((t) => `${t.drawer}: ${t.capacity || 'no limit'}`).join(', ')}.</li>
				<li>Everything else (fallback_ms, far_hi, trims, long_chk, left_chk) is shown and set only at the machine's own console, over the cable.</li>
			</ul>
			<p class="note">The machine's own limit per drawer{view.boardFullAt ? `: ${view.boardFullAt.slice(1).map((f, i) => `${i + 1}: ${f || 'no limit'}`).join(', ')}` : ' is not known yet'}. It pauses with "Drawer n is full" before it tilts a card for a full drawer. The small catchers of the table rig hold 6 (drawers 1 to 3 and 6 to 8) and 12 cards; with real drawers set a higher limit, or 0 for the machine's general limit.</p>
			<div class="row">
				<label>Drawer <input type="number" min="1" max="10" bind:value={limitDrawer} style="width: 4em" /></label>
				<label>full at <input type="number" min="0" max="250" bind:value={limitCards} style="width: 5em" /> cards</label>
				<button onclick={setLimit} disabled={!['idle', 'paused', 'finished'].includes(view.state) || view.linkLost}>Set this limit on the machine</button>
			</div>
			{#if !['idle', 'paused', 'finished'].includes(view.state)}<p class="note">Limits can be changed while the machine is paused or not sorting.</p>{/if}
			{#if view.limitNote}<p class="note">{view.limitNote}</p>{/if}
			<ul class="note" hidden>
			</ul>
		</details>
	{/if}
	<h2>Session log</h2>
	<div class="row">
		<button onclick={download} disabled={!inventory.log.length}>Save as CSV ({inventory.log.length} rows)</button>
		<button onclick={copyCsv} disabled={!inventory.log.length}>{copied ? 'Copied' : 'Copy'}</button>
		<button class="danger" onclick={clearSession} disabled={!inventory.log.length}>Clear</button>
	</div>
	<div class="wide">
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
	</div>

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
	h2 .sub {
		font-size: var(--text-s);
		font-weight: 400;
		color: var(--ink-2);
	}
	.big {
		font-size: var(--text-l);
		padding: var(--s3) var(--s5);
		min-height: 3.5rem;
	}
	/* --- the part to read from a metre away ------------------------------------------------ */
	.status {
		margin: var(--s3) 0 var(--s4);
		padding: var(--s4);
		border-radius: var(--radius-l);
		background: var(--surface);
		box-shadow: var(--shadow);
		text-align: center;
		border-top: 0.5rem solid var(--accent);
	}
	.status.idle,
	.status.finished {
		border-top-color: var(--line);
	}
	.status h2 {
		margin: 0 0 var(--s2);
		font-size: var(--text-2xl);
		line-height: 1.15;
	}
	/* A pause cannot be overlooked: the whole panel is amber, with a striped band on top, in both themes. */
	.status.alarm {
		background: var(--pause);
		color: var(--pause-ink);
		border-top: 0;
		border: 3px solid var(--pause-line);
		background-image: repeating-linear-gradient(135deg, var(--pause-line) 0 0.75rem, transparent 0.75rem 1.5rem);
		background-size: 100% 0.75rem;
		background-repeat: no-repeat;
		padding-top: calc(var(--s4) + 0.75rem);
	}
	.status.alarm :global(a) {
		color: inherit;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: var(--s2);
		margin: 0 0 var(--s2);
		padding: var(--s1) var(--s3);
		border-radius: 2rem;
		font-size: var(--text-s);
		font-weight: 700;
		letter-spacing: 0.08em;
		background: var(--surface-2);
		color: var(--ink);
	}
	.chip .mark {
		width: 0.8rem;
		height: 0.8rem;
		border-radius: 50%;
		background: var(--ink-2);
	}
	/* Running: a triangle. Paused: two bars. Not connected: a ring. Finished: a square. */
	.chip.run {
		background: var(--accent-soft);
	}
	.chip.run .mark {
		border-radius: 0;
		width: 0;
		height: 0;
		background: none;
		border-left: 0.8rem solid var(--accent);
		border-top: 0.45rem solid transparent;
		border-bottom: 0.45rem solid transparent;
	}
	.chip.pause,
	.chip.lost {
		background: var(--pause-ink);
		color: var(--pause);
	}
	.chip.pause .mark {
		border-radius: 0;
		background: none;
		border-left: 0.28rem solid var(--pause);
		border-right: 0.28rem solid var(--pause);
		width: 0.8rem;
	}
	.chip.lost .mark {
		background: none;
		border: 0.2rem solid var(--pause);
	}
	.chip.done .mark {
		border-radius: 0.15rem;
		background: var(--ok);
	}
	.status .steps {
		font-size: var(--text-l);
		line-height: 1.4;
		margin: var(--s2) 0;
	}
	.status ol.steps {
		text-align: left;
		font-size: var(--text-m);
	}
	/* The machine's own words, with its hint lines one per line. */
	.status .why {
		font-size: var(--text-s);
		white-space: pre-line;
		text-align: left;
		margin: var(--s3) 0;
		padding: var(--s2) var(--s3);
		border-left: 3px solid currentColor;
		opacity: 0.92;
	}
	/* Buttons of the status panel: full width, one under the other, the main one first and in thumb reach. */
	.status > :global(button),
	.status .actions > :global(button) {
		display: block;
		width: 100%;
		margin: var(--s2) 0 0;
	}
	.status .actions {
		position: sticky;
		bottom: var(--s2);
	}
	.status .apart {
		margin: var(--s5) 0 0;
		padding-top: var(--s3);
		border-top: 1px dashed currentColor;
		text-align: right;
	}
	.now {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--s4);
		text-align: left;
		margin-bottom: var(--s3);
	}
	.now .drawer {
		display: flex;
		flex-direction: column;
		align-items: center;
		font-size: var(--text-drawer);
		font-weight: 800;
		line-height: 0.95;
		min-width: 1.3em;
		color: var(--accent);
		font-variant-numeric: tabular-nums;
	}
	.now .drawer .label {
		font-size: var(--text-s);
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--ink-2);
		line-height: 1.4;
	}
	.now .drawer.reject {
		color: var(--warn-ink);
	}
	.now .what {
		min-width: 0;
	}
	.now .name {
		font-size: var(--text-xl);
		font-weight: 700;
		line-height: 1.2;
		overflow-wrap: anywhere;
	}
	.tally {
		display: flex;
		justify-content: center;
		gap: var(--s4);
		flex-wrap: wrap;
		margin: 0 0 var(--s3);
		font-size: var(--text-m);
		color: var(--ink-2);
	}
	.tally b {
		font-size: var(--text-l);
		color: var(--ink);
		font-variant-numeric: tabular-nums;
	}
	.stage.small {
		max-width: 14rem;
	}
	/* "Look by hand": impossible to overlook. */
	.redhead {
		display: flex;
		align-items: center;
		gap: var(--s2);
		margin: var(--s4) 0 var(--s2);
		padding: var(--s2) var(--s3);
		border-radius: var(--radius-m);
		background: var(--danger);
		color: var(--danger-ink);
		font-size: var(--text-l);
	}
	.redhead span {
		display: grid;
		place-items: center;
		width: 1.8rem;
		height: 1.8rem;
		border-radius: 50%;
		background: var(--danger-ink);
		color: var(--danger);
		font-weight: 900;
	}
	/* "Undo" for an emptied drawer: stays in sight while it counts. */
	.undo {
		position: sticky;
		top: var(--s2);
		z-index: 5;
		display: flex;
		gap: var(--s3);
		align-items: center;
		justify-content: space-between;
		padding: var(--s2) var(--s3);
		margin: var(--s2) 0;
		border-radius: var(--radius-m);
		border: 2px solid var(--pause-line);
		background: var(--pause-soft);
		color: var(--ink);
		box-shadow: var(--shadow);
	}
	details.odd {
		margin-top: var(--s4);
		text-align: left;
	}
	details.odd summary {
		min-height: var(--touch);
		display: flex;
		align-items: center;
		cursor: pointer;
	}
</style>
