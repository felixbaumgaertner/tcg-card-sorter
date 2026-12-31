import { describe, expect, it } from 'vitest';
import { firmwareHere, pauseReasons, sorterLines } from './fwtext';
import { BUTTON_COUNT, BUTTON_TOOK, LENGTH_UNKNOWN, ownerWords, pauseKind } from './words';

describe("the board's words on the owner's screen", () => {
	const shown = [
		"PAUSED at card 3 (2 sorted, 0 rejected so far): The card did not leave the platform at the first tilt (no retry). Take it out from the top: into drawer 4 by hand and 'resume counted', or back on the stack and 'resume'. | run 12",
		"PAUSED at card 3 (2 sorted, 0 rejected so far): The card is gone from the platform. If it is in drawer 4 now (fell, or put there by hand): 'resume counted'. If it is back on the stack: 'resume' again.",
		"Card 3 is back on the platform after the stop: it is NOT counted. Take it out from the top, back on the stack, then 'resume'. If it falls into slot 4 after all: 'resume counted'.",
		"  Card 3 was leaving for slot 4 when the run stopped. If it has fallen into slot 4: 'resume counted'. If it is still on the platform: take it out from the top, put it back on the stack, then 'resume'.",
		"PAUSED at card 1 (0 sorted, 0 rejected so far): No slot was named for the waiting card in time. Send 'to <slot>' to go on with it, or take it off and 'resume'.",
		"Sorting until stopped; each card waits for 'to <slot>'.",
		"Sorting 8 cards; each waits for 'to <slot>'. | run 4",
		"DRAWER FULL 4: 98 cards, full at 98. Card 99 still waits. Empty drawer 4, send 'emptied 4', then 'to 4 99' again.",
		"'resume counted' is only for a pause whose card is NOT counted (did not leave, in the slot mouth, read again after the drop, a stop while it was leaving) when that card is in its drawer now and the platform is empty. Use 'resume'.",
		"A card is still on the tilted platform and the gate is open. Take it out from the top first, then 'resume'. Nothing moved.",
		"  The card of this drop is NOT counted yet: at 'resume' or 'drop' it is counted if the gate had opened and it is gone from the platform then.",
		'Card 3 is taken as lying in slot 4.'
	];
	it('names buttons and drawers, never a console command or "slot"', () => {
		for (const line of shown) {
			const out = ownerWords(line);
			expect(out, line).not.toMatch(/'resume|'to |'emptied|'drop'|\bslot\b|\| run|sorted, \d+ rejected so far/i);
		}
		expect(ownerWords(shown[0])).toBe(`Paused at card 3: The card did not leave the platform at the first tilt (no retry). Take it out from the top. Then either put it into drawer 4 by hand and press "${BUTTON_COUNT}", or put it back on the stack and press "${BUTTON_TOOK}".`);
		expect(ownerWords(shown[7])).toBe('DRAWER FULL 4: 98 cards, full at 98. Card 99 still waits. Empty drawer 4, press "I emptied drawer 4", then Resume.');
	});
	it('a start refused because the usual card length is not known is said in plain words, with what to do', () => {
		const said = ownerWords("Cannot sort: the usual card length over sensor 1 is not known (nothing saved): two cards lying 4 to 13 mm apart would pass as one. Feed 5 single cards ('feed 5'), then 'long set' and 'save'. Nothing started.");
		expect(said).toBe(LENGTH_UNKNOWN);
		expect(said).toMatch(/feed 5/);
		expect(said).not.toMatch(/sensor 1|Cannot sort/);
	});
	// The sentences above are typed in; these are the firmware's own, read from its sources: a
	// rewording that the patterns of words.ts no longer catch fails here.
	it.skipIf(!firmwareHere)('every pause reason and every line of the sort cycle in the firmware sources comes out without console wording', () => {
		const lines = [...pauseReasons().map((r) => `PAUSED at card 3 (2 sorted, 0 rejected so far): ${r} | run 12`), ...sorterLines()];
		expect(lines.length).toBeGreaterThan(40);
		const left = lines.map((l) => ownerWords(l)).filter((out) => /'resume|'to |'emptied|'drop'|'slot |'sort'|'pause'|'home'|\bslots?\b|\| run \d/i.test(out));
		expect(left).toEqual([]);
	});
	it.skipIf(!firmwareHere)('in pass 2+ no pause reason of the firmware says "back on the stack"', () => {
		const left = pauseReasons().map((r) => ownerWords(`PAUSED at card 3 (2 sorted, 0 rejected so far): ${r}`, true)).filter((out) => /back on the stack/i.test(out));
		expect(left).toEqual([]);
	});
	it('in pass 2+ of a full order no line says "back on the stack", except the page\'s own warning', () => {
		for (const line of shown) expect(ownerWords(line, true), line).not.toMatch(/back on the stack/);
		const own = 'PASS 2 OF A FULL ORDER: do NOT put the card back on the stack (it would be fed last and end out of place). Lay it aside and sort it in by hand at the end.';
		expect(ownerWords(`${shown[0]}\n${own}`, true).split('\n')[1]).toBe(own);
		expect(ownerWords(shown[1], true)).toMatch(/If you took it out: press "I took the card off the platform: resume"\.$/);
	});
	it('tells a pause without a card on the platform from one with a card', () => {
		expect(pauseKind("PAUSED at card 2 (1 sorted, 0 rejected so far): No card reached the platform (both corner sensors empty). Look between rollers and platform, then 'resume'.")).toBe('nocard');
		expect(pauseKind("PAUSED at card 2 (1 sorted, 0 rejected so far): The feeder stopped (its message is above). Clear it, then 'resume'.")).toBe('nocard');
		expect(pauseKind('Connected again. If the machine still holds the run, Resume goes on with the card that lies on the platform.')).toBe('connected');
		expect(pauseKind(shown[0])).toBe('card');
	});
});
