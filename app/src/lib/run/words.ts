// The board's lines are written for its console: they name commands ('resume counted', 'to <slot>')
// and say "slot". On the owner's screen the same sentences name the page's buttons and say "drawer".
// Only for showing: every rule of the run reads the board's own words.

export const BUTTON_TOOK = 'I took the card off the platform: resume';
/** At a pause where no sensor sees the card that was sent: nothing lay there, so it fell somewhere (red list). */
export const BUTTON_NONE = 'No card lay on the platform: resume';
/** The two answers to the board's question "Did you take a card out of a SLOT MOUTH or the PIPE?" (firmware review 5). */
export const BUTTON_PLACE_NO = 'No card came out of a drawer mouth or the pipe: it stays counted';
export const BUTTON_PLACE_YES = 'I took a card out of a drawer mouth or the pipe: take its count back';
export const BUTTON_COUNT = 'It lies in its drawer now (it fell, or I put it there): count it';

/** Shown instead of the board's "Cannot sort: the usual card length over sensor 1 is not known ...". */
export const LENGTH_UNKNOWN =
	'The machine does not start: it has not learnt yet how long one card is. Without that it would take two cards that lie a little apart for one card. ' +
	'It has to be taught once, at the machine\'s own console (USB cable to a computer; this page cannot do it): type "set hub 0", then "feed 5" (it feeds 5 single cards), ' +
	'then "long set", "set hub 1" and "save". After that press Start here again. Nothing has moved.';

/**
 * `aside`: pass 2 or later of a full order, where a card that was taken out does not go back on the
 * stack (it would be fed last and end out of place): the board's "back on the stack" is said as "lay it aside".
 */
export function ownerWords(text: string, aside = false): string {
	return text
		.split('\n')
		.map((line) => {
			// This page's own sentence about pass 2+ stays as it is.
			if (/^PASS \d+ OF A FULL ORDER/.test(line)) return line;
			// The board refuses every run while it does not know the usual card length (firmware review 5). What it asks for
			// are commands of its own console; this page cannot send them. Said in plain words, the commands named for the cable.
			if (/usual card length over sensor 1 is not known/.test(line)) return LENGTH_UNKNOWN;
			let s = line.replace(/\s*\|\s*run \d+\s*$/, '');
			// Review 5, the board's question after a corner sensor read something in a pause: the page's two buttons.
			s = s.replace(/Did you take a card out of a SLOT MOUTH or the PIPE(?: \(look in from above\))?\? No: 'resume counted'\. If it is back on the stack: 'resume' again\./, `Did you take a card out of a DRAWER MOUTH or the PIPE (look in from above)? No: press "${BUTTON_PLACE_NO}". Yes: press "${BUTTON_PLACE_YES}".`);
			// (the same question after "Run finished", firmware of 2026-12-31: there a card on the platform is the last card too)
			s = s.replace(/(A corner sensor read something) \S[^?]*? a SLOT MOUTH or the PIPE\? No: 'resume counted'\. If it is back on the stack: 'resume' again\./, `$1 after the run. Did you take a card off the PLATFORM, out of a DRAWER MOUTH or out of the PIPE? No: press "${BUTTON_PLACE_NO}". Yes: press "${BUTTON_PLACE_YES}".`);
			// (a drop typed at the machine's own console while this run is paused: refused by the machine)
			s = s.replace(/^A run is paused: 'resume' it or 'drop' it first, then 'slot (\d+)'\. Nothing moved\.$/, 'Somebody typed a single drop into drawer $1 at the machine\'s own console while this run is paused. The machine did not do it: the run has to go on or be forgotten first. Nothing moved.');
			s = s.replace(/^Drop into slot (\d+): a corner sensor/, 'Drop into drawer $1 (typed at the machine): a corner sensor');
			s = s.replace(/^PAUSED at card (\d+)(?: \(\d+ sorted, \d+ rejected so far\))?: /, 'Paused at card $1: ');
			s = s.replace(/^Sorting until stopped; each card waits for 'to <slot>'\./, 'The machine sorts until it is stopped; every card waits for this page to name its drawer.');
			s = s.replace(/^Sorting (\d+) cards?; each waits for 'to <slot>'\./, 'The machine sorts $1 card(s); every card waits for this page to name its drawer.');
			s = s.replace(/No slot was named for the waiting card in time\. Send 'to <slot>' to go on with it, or take it off and 'resume'\./, 'This page did not name a drawer for the waiting card in time. Take the card off the platform, then Resume.');
			s = s.replace(/: into drawer (\d+) by hand and 'resume counted', or back on the stack and 'resume'\./, `. Then either put it into drawer $1 by hand and press "${BUTTON_COUNT}", or put it back on the stack and press "${BUTTON_TOOK}".`);
			s = s.replace(/If it is in drawer (\d+) now \(fell, or put there by hand\): 'resume counted'\. If it is back on the stack: 'resume' again\./, `If it is in drawer $1 now (fell, or put there by hand): press "${BUTTON_COUNT}". If it is back on the stack: press "${BUTTON_TOOK}".`);
			s = s.replace(/'resume counted' is only for/, `"${BUTTON_COUNT}" is only for`);
			s = s.replace(/: 'resume counted'/g, `: press "${BUTTON_COUNT}"`);
			s = s.replace(/'resume counted'/g, `the button "${BUTTON_COUNT}"`);
			s = s.replace(/(?:type|send) 'emptied (\d+)'/gi, 'press "I emptied drawer $1"');
			s = s.replace(/'emptied (\d+)'/g, '"I emptied drawer $1"');
			s = s.replace(/, then 'to \d+ \d+' again/g, ', then Resume');
			s = s.replace(/, then 'slot \d+' again \(or another slot\)/g, '');
			s = s.replace(/Use 'resume'\./g, 'Use Resume.');
			s = s.replace(/'resume' again/g, 'Resume again');
			s = s.replace(/(at|before) 'resume' or 'drop'/g, '$1 Resume or "Forget this run"');
			s = s.replace(/'resume' goes on; a new 'sort' starts afresh\./, 'Resume goes on; Start begins a new run.');
			s = s.replace(/'resume'/g, 'Resume');
			s = s.replace(/'drop'/g, '"Forget this run"');
			s = s.replace(/\bslots\b/g, 'drawers').replace(/\bSlots\b/g, 'Drawers').replace(/\bslot\b/g, 'drawer').replace(/\bSlot\b/g, 'Drawer');
			if (aside) {
				s = s.replace(/If it is back on the stack:/g, 'If you took it out:');
				s = s.replace(/or put it back on the stack and press/g, 'or lay it aside and press');
				s = s.replace(/put it back on the stack/g, 'lay it aside');
				s = s.replace(/or back on the stack and/g, 'or lay it aside and');
				s = s.replace(/, back on the stack,/g, ', lay it aside,');
				s = s.replace(/, back on the stack one by one,/g, ', lay them aside,');
				s = s.replace(/: all back on the stack\./g, ': lay all of them aside.');
				s = s.replace(/, back on the stack(\.|;| before|$)/g, ', lay it aside$1');
				s = s.replace(/: back on the stack,/g, ': lay it aside,');
				s = s.replace(/goes back on the stack/g, 'is laid aside');
			}
			return s;
		})
		.join('\n');
}

/** What kind of pause the board's words describe, for the headline: is there a card to take out at all? */
export function pauseKind(message: string): 'nocard' | 'connected' | 'card' {
	if (/^Connected again/.test(message)) return 'connected';
	if (/No card reached the platform|The feeder stopped/.test(message)) return 'nocard';
	return 'card';
}
