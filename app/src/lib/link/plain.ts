// Lines of the board that this page knowingly has no own meaning for: it shows them as said (the
// last one under "The machine says") or, for lines under a PAUSED line, with the pause. The
// cross-test against the real firmware fails on a line that is neither parsed (link.ts parseLine)
// nor listed here, so a new line of the firmware is looked at once by a person.
export const PLAIN_LINES: readonly RegExp[] = [
	// lines under another line: hints of a pause (kept with it, session.ts), details of `status` and of the feeder
	/^\s{2,}\S/,
	// `home`
	/^First 'home' since power-on/,
	/^Both servos stand level/,
	// `status`, below the lines the page reads
	/^bluetooth: /,
	/^control loop: /,
	/^feeder: /,
	/^sensor \d+: /,
	/^feed motor: /,
	/^platform servo: /,
	/^gate servo: /,
	/^corner left: /,
	/^Note: the FAR level/,
	/^Shell: \d+ degree/,
	// the feeder's own report of a card, and its stop (a PAUSED line of the sorter follows)
	/^card \d+ ok: /,
	/^(FAULT|STOPPED|JAM) in step \w+ after \d+ ms/,
	// the board's own reject of a card that does not lie flat (`card done ... (rejected)` follows)
	/^card \d+ does not lie flat .*: rejected into slot \d+/,
	// answers to `drop` and to a start over a paused run
	/^The paused run is dropped/,
	// after a stop or 'resume counted' at the last card, before "Run finished"
	/^Card \d+ was the last of the run/,
	/^Card \d+ is taken as lying in slot \d+/,
	/^DRAWER COUNTS UNSURE/,
	/^  Still unsure: drawer( \d+)+\.$/,
	/^Not changed: card \d+ left for drawer \d+ just before the stop and is counted within a second\. Send it again then\.$/,
	/^servo cal: (WAITING\. Drawer \d+ holds \d+ cards, its limit\.|goes on\.|stopped while it waited for an emptied drawer)/,
	// far_chk 0: the page keeps the warning on the screen while the run goes on (session.ts, `warning`)
	/^WARNING: far_chk 0/,
	// a levelling outside a run was stopped: the page asks for Home (session.ts)
	/^STOPPED while the servos went level/,
	// the board restarted during a single drop typed at its console: no card of a run; the page shows it as a note (session.ts, `restartNote`)
	/^RESTARTED during the drop into slot \d+/,
	// after a stop while a card was leaving (the page adds the first to the pause it belongs to; both name 'resume counted' where it applies)
	/^Card \d+ is (?:back on the platform|read at the platform again) after the stop/,
	// firmware 51cef40: the card counted last is read again at the next start or hand feed, outside a run (`card undone` came before it)
	/^Card \d+, counted in drawer \d+, is read at the platform again: its count is taken back/,
	// sensor 1 saw a card after the exit rollers were switched off, nothing running: shown as said; the next start asks to look
	/^A second card came in as the rollers ran out/,
	// firmware review 5
	/^WARNING: long_chk 0:/,
	/^Card \d+ was leaving for drawer \d+ and is in NO count/,
	/^A card is read at the platform after the stop: the SECOND card, or card \d+ come back/,
	/^Card \d+ stays counted in drawer \d+\./,
	/^Card \d+ had left for slot \d+ before the stop/,
	/^Card \d+: the corner sensors were switched off during the pause/,
	/^Note: corner sensors are switched off/,
	// the board's own reject of a card that moved (`card done ... (rejected)` follows)
	/^card \d+ moved on the platform before the gate opened: rejected into slot \d+/,
	// commands typed at the board's console that this page never sends (`slot`, `deal`, `left`, a mistyped `emptied`)
	/^DRAWER FULL \d+: .*Not dropped/,
	/^Drop into slot \d+/,
	/^A card was on its way when the run stopped.*then 'slot \d+' again\. Nothing moved\.$/,
	/^Give at least one slot/,
	/^At most \d+ slots in one list/,
	/^The drop is not repeated/,
	/^Use: emptied /,
	/^Time from the gate-open command/,
	/^Cards that needed a tilt retry/
];

export const plainLine = (text: string): boolean => PLAIN_LINES.some((p) => p.test(text));
