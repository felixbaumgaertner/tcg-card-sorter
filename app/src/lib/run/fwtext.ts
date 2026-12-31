// Test helper (not part of the page): the texts the firmware can say, read from its sources, so
// that the page's wording tables are checked against the real words and not against sentences
// typed into a test (review 6, finding 12).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// (FW_SRC: another copy of the sources, e.g. a commit extracted to a scratch folder while the working tree is being edited)
const FW = process.env.FW_SRC ? resolve(process.env.FW_SRC) : resolve(__dirname, '../../../../firmware/src');
export const firmwareHere = existsSync(resolve(FW, 'sort_logic.cpp'));

const fill = (text: string) => text.replace(/card%s/g, 'cards').replace(/ \| run %d$/, '').replace(/%d/g, '4').replace(/%s/g, 'both').replace(/\\"/g, '"').replace(/\\n$/, '');

function source(files: string[]): string {
	// Adjacent C string literals are one string.
	return files.map((f) => readFileSync(resolve(FW, f), 'utf8')).join('\n').replace(/"\s*\n\s*"/g, '');
}

/** Every text the firmware can put after "PAUSED at card n (...): ". */
export function pauseReasons(): string[] {
	// (every source file: a pause may be asked for from anywhere)
	const src = source(readdirSync(FW).filter((f) => /\.(cpp|h)$/.test(f)).sort());
	const out = new Set<string>();
	for (const m of src.matchAll(/(?:pauseSelf|allStop|pauseRequest|pauseWhenLevel|snprintf\((?:why_?),\s*sizeof\(why_?\),)\s*\(?\s*"((?:[^"\\]|\\.)*)"/g)) {
		const text = fill(m[1]);
		if (!/^Not started|^Cannot sort/.test(text)) out.add(text);
	}
	// The question at `resume` is printed as a whole PAUSED line.
	for (const m of src.matchAll(/"PAUSED at card %d \([^)]*\): ((?:[^"\\]|\\.)*)"/g)) if (!m[1].startsWith('%s')) out.add(fill(m[1]));
	return [...out];
}

/** Every line the sort cycle says to the phone (sort_logic.cpp, `io_.say`), with numbers filled in. */
export function sorterLines(): string[] {
	const src = source(['sort_logic.cpp']);
	return [...new Set([...src.matchAll(/io_\.say\("((?:[^"\\]|\\.)*)"/g)].map((m) => fill(m[1])))];
}

/** The firmware's sources as one text (string literals joined). */
export const firmwareText = () => source(['sort_logic.cpp', 'console.cpp', 'main.cpp']);
