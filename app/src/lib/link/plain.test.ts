import { describe, expect, it } from 'vitest';
import { firmwareHere, sorterLines } from '../run/fwtext';
import { parseLine } from './link';
import { plainLine } from './plain';

describe('lines of the firmware the page has no own meaning for', () => {
	it.skipIf(!firmwareHere)('every line the sort cycle can say (firmware/src/sort_logic.cpp) is read by the page or listed as plain: a new line fails here', () => {
		const lines = sorterLines();
		expect(lines.length).toBeGreaterThan(60);
		// (a bare format such as "%s" is no line of its own)
		const unknown = lines.filter((l) => l.length > 6 && parseLine(l).kind === 'other' && !plainLine(l));
		expect(unknown).toEqual([]);
	});
});
