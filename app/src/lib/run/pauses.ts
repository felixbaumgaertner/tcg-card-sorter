// Every reason the board gives in a PAUSED line, and what it says about the card in work.
//
// The rule (review 6, finding 1): a card that was SENT to a drawer and is neither confirmed
// (`card done`) nor taken back goes onto the "look by hand" list when the run goes on, UNLESS the
// pause reason is positively known to mean "the card is still held by the machine or lies where a
// sensor sees it". A reason this file does not know is therefore treated as "nobody knows where
// the card is", never as "it is still there". pauses.test.ts reads the firmware's sources and
// fails when the firmware has a reason that is not listed here.
//
// Pure.

export type Fate =
	/** The card lies on the platform or in the rollers, or no card was in work: nothing to look for. */
	| 'there'
	/** The gate stood open with the card on the tilted platform: it is there, or fell into its drawer. The owner says which. */
	| 'leaving'
	/** No sensor can say where the card is: taken off by the owner, or fallen somewhere. */
	| 'unknown';

/** A part of the reason that names it, and the card's fate. The firmware's own words (firmware/src). */
export const PAUSE_REASONS: readonly (readonly [string, Fate])[] = [
	// sort_logic.cpp, pauseSelf
	['The card does not lie flat and the card before it went missing', 'there'],
	['The card is still in the rollers', 'there'],
	['No card reached the platform', 'there'],
	['The card lies crooked or short', 'there'],
	// Measured long before it was asked for or tilted: the card (or two) waits level on the platform.
	['The card measured', 'there'],
	['is full. Empty it', 'there'],
	// (firmware 51cef40: "read at the platform" = on it, in a slot mouth or in the pipe)
	['After the drop a card is read at the platform', 'there'],
	['A card is caught under the gate', 'there'],
	['Sensor 1 sees a card: it is stuck in the rollers', 'there'],
	// The card counted last came back (probation, firmware review 4): its count is taken back, the PAUSED line names it.
	['is read at the platform again: it is NOT counted any more', 'there'],
	// Review 5: a reading alone changes no count (it may be a hand). The run is open again, its last card stays counted.
	['A corner sensor read something after the run had ended', 'there'],
	// Review 5, the board's question at Resume: was a card taken out of a slot mouth or the pipe? The card stays counted
	// until the owner says so (the page asks with two buttons, SortRun.placeAsk).
	// (two wordings since 2026-12-31: "... in this pause. Did you take a card out of a SLOT MOUTH or the PIPE?" and, after
	//  "Run finished", "... after the run. Card taken from the PLATFORM, a SLOT MOUTH or the PIPE?")
	['a SLOT MOUTH or the PIPE? No:', 'there'],
	['so no new card is fed', 'there'],
	['The feeder did not start', 'there'],
	['The feeder stopped', 'there'],
	['A card is read at the platform but sensor 1 saw none pass', 'there'],
	// Sensor 1 saw a card outside a feed: nothing is counted, every card is to be taken out. The card in work may have
	// slid through an open gate or off a tilted platform (the hint lines say so): where it is, nobody knows.
	['A second card came in behind this one', 'unknown'],
	['No slot was named for the waiting card in time', 'there'],
	// NOT counted before the pause any more (firmware review 4): it left the corners, nobody knows where to.
	// 'resume counted' counts it, a plain 'resume' asks.
	['The card left at an unusual time', 'leaving'],
	['The card did not leave the platform', 'leaving'],
	['The card is gone from the platform', 'leaving'],
	['card in the slot mouth', 'leaving'],
	// The card slid off the sensors during the tilt, the gate shut: on the platform, or fallen early
	// into its slot or a flatter one (a platform servo slower than tilt_dps).
	['The card moved before the gate opened', 'unknown'],
	['The card that moved before the gate opened is not seen', 'unknown'],
	['A card was on its way when the run stopped, and no sensor sees one now', 'unknown'],
	// console.cpp, main.cpp: stops from outside. Where the card is, the hint lines below the PAUSED line say.
	['Paused on request.', 'there'],
	['Stopped.', 'there'],
	['Button pressed.', 'there'],
	['The Bluetooth connection to the phone was lost', 'there'],
	['The Bluetooth connection was lost during', 'there'],
	['The feed motor has power but does not turn', 'there'],
	['The exit motor has power but does not turn', 'there'],
	['A motor ran too long with nothing happening', 'there'],
	['The control loop stood still', 'there']
];

/** Hint lines under a PAUSED line (they begin with two blanks) that change what is known about the card. */
const HINTS: readonly (readonly [RegExp, Fate])[] = [
	[/No corner sensor sees the card now|It may have FALLEN|It may have slid off|had moved before the gate opened|A card was on its way/, 'unknown'],
	[/'resume counted'/, 'leaving']
];

/** The listed reason a PAUSED text carries, or null: a text this page does not know. */
export function knownPause(reason: string): Fate | null {
	// (the longest listed part wins: "The card that moved ... is not seen" before "The card moved ...")
	let best: readonly [string, Fate] | null = null;
	for (const entry of PAUSE_REASONS) if (reason.includes(entry[0]) && (!best || entry[0].length > best[0].length)) best = entry;
	return best ? best[1] : null;
}

const RANK: Record<Fate, number> = { there: 0, leaving: 1, unknown: 2 };

/** Where the card in work is, by the PAUSED text and the hint lines that followed it. Unknown text: unknown. */
export function cardFate(reason: string, hints: readonly string[] = []): Fate {
	let fate: Fate = knownPause(reason) ?? 'unknown';
	for (const hint of hints) for (const [pattern, f] of HINTS) if (pattern.test(hint) && RANK[f] > RANK[fate]) fate = f;
	return fate;
}

/** The last line the firmware prints under a stop: it says nothing about the card. */
export const TRAILER = /'resume' goes on; a new 'sort' starts afresh/;

/**
 * Not a text of the board: the page's own reason for a pause it learned of from `status` only (the
 * PAUSED line was lost on the way). Classified nowhere above, so the card in work counts as 'unknown'.
 */
export const LOST_PAUSE = 'The machine stands paused, and the line saying why did not reach the phone. Look at the machine: at the platform, under the gate and into the pipe.';
