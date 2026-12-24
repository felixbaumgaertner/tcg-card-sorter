// The board's lines are written for its console: they name commands ('resume counted', 'to <slot>')
// and say "slot". On the owner's screen the same sentences name the page's buttons and say "drawer".
// Only for showing: every rule of the run reads the board's own words.

export const BUTTON_TOOK = 'I took the card off the platform: resume';
export const BUTTON_COUNT = 'It lies in its drawer now (it fell, or I put it there): count it';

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
			let s = line.replace(/\s*\|\s*run \d+\s*$/, '');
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
			s = s.replace(/'resume'/g, 'Resume');
			s = s.replace(/'drop'/g, '"Forget this run"');
			s = s.replace(/\bslots\b/g, 'drawers').replace(/\bSlots\b/g, 'Drawers').replace(/\bslot\b/g, 'drawer').replace(/\bSlot\b/g, 'Drawer');
			if (aside) {
				s = s.replace(/If it is back on the stack:/g, 'If you took it out:');
				s = s.replace(/or put it back on the stack and press/g, 'or lay it aside and press');
				s = s.replace(/put it back on the stack/g, 'lay it aside');
				s = s.replace(/or back on the stack and/g, 'or lay it aside and');
				s = s.replace(/, back on the stack,/g, ', lay it aside,');
			}
			return s;
		})
		.join('\n');
}

/** What kind of pause the board's words describe, for the headline: is there a card to take out at all? */
export function pauseKind(message: string): 'nocard' | 'connected' | 'card' {
	if (/^Connected again/.test(message)) return 'connected';
	if (/No card reached the platform|The feeder stopped|no card came/.test(message)) return 'nocard';
	return 'card';
}
