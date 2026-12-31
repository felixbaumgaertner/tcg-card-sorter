import { describe, expect, it } from 'vitest';
import { firmwareHere as here, firmwareText, pauseReasons as firmwareReasons } from './fwtext';
import { cardFate, knownPause, PAUSE_REASONS } from './pauses';

describe('pause reasons', () => {
	it.skipIf(!here)('every PAUSED reason in the firmware sources is classified here (a new text fails this test)', () => {
		const reasons = firmwareReasons();
		expect(reasons.length).toBeGreaterThanOrEqual(28);
		const unknown = reasons.filter((r) => knownPause(r) === null);
		expect(unknown).toEqual([]);
	});
	it.skipIf(!here)('every listed reason still stands in the firmware sources (a reworded text fails this test)', () => {
		const src = firmwareText();
		const gone = PAUSE_REASONS.map(([part]) => part).filter((part) => !src.includes(part) && !src.includes(part.replace(/^is full/, 'Drawer %d is full')));
		expect(gone).toEqual([]);
	});
	it('a text nobody listed means "nobody knows where the card is", never "it is still there"', () => {
		expect(knownPause('Something the firmware says from tomorrow on.')).toBeNull();
		expect(cardFate('Something the firmware says from tomorrow on.')).toBe('unknown');
	});
	it('knows the three kinds, and hint lines can only make it less certain', () => {
		expect(cardFate("The card lies crooked or short: only the LEFT corner sensor sees it. Take it off, put it back on the stack, then 'resume'.")).toBe('there');
		expect(cardFate("The card did not leave the platform at the first tilt (no retry). Take it out from the top: into drawer 4 by hand and 'resume counted', or back on the stack and 'resume'.")).toBe('leaving');
		expect(cardFate("The card moved before the gate opened (left corner sensor went empty). Gate NOT opened, platform level. Take the card off, put it back on the stack, then 'resume'.")).toBe('unknown');
		expect(cardFate("The card that moved before the gate opened is not seen. It may have FALLEN during the tilt, into slot 4 or a flatter one on that side: look there. Then 'resume' again.")).toBe('unknown');
		expect(cardFate('Stopped.')).toBe('there');
		expect(cardFate('Stopped.', ["  Card 7 was leaving for slot 4 when the run stopped. If it has fallen into slot 4: 'resume counted'. If it is still on the platform: take it out from the top, put it back on the stack, then 'resume'."])).toBe('leaving');
		expect(cardFate('Stopped.', ['  Card 7 had moved before the gate opened. If it does not lie on the platform: It may have FALLEN during the tilt, into slot 4 or a flatter one on that side: look there. It is NOT counted.'])).toBe('unknown');
		expect(cardFate('Stopped.', ['  A card was on its way: take it off the platform or out of the rollers and put it back on the stack before \'resume\'.'])).toBe('unknown');
		expect(cardFate("The card did not leave the platform. Gate is open", ['  It may have slid off the platform: look into the drawers under it.'])).toBe('unknown');
	});
});
