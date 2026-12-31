# Card Sorter: the phone side

A web page for the phone that sits on the sorter's arm. It reads the printed code of the card on
the platform, decides which drawer the card goes to, and tells the machine. It is a static site
(SvelteKit); nothing is sent anywhere.

## Pages

| Page | What it is for |
|---|---|
| `/probe` | Shows what the phone's browser offers: camera sizes, light, zoom, focus, WebGPU, Bluetooth, USB. |
| `/sort` | The sort tables: by domain, rarity, value or set and number. Ten drawers, one of them the reject drawer. Also the plan for a full order by set and number in several passes. |
| `/arm` | First session with the phone on the arm: height finder (px/mm, sharpness, glare, raise / lower), phone light on against off, and all test results as one text to paste back. |
| `/dock` | The reader for a card lying in the dock: set-up with the paper template, read, check that the card lies right, and a test table (right / unread / WRONG, ms per card). |
| `/run` | A sorting run with the machine over Bluetooth (or USB, or a pretend machine): big status, counts and value per drawer, "what is in drawer N", session log with CSV export. |
| `/ocr-test` | The older free reader: phone held by hand over a card. |

The site is an installable offline app: after the first visit everything (pages, reader models,
WASM files) is stored on the phone by `src/service-worker.ts` and it starts without internet. A
new version is fetched when online and offered with "Reload now"; it never reloads by itself.

## Run it

```sh
npm install
npm run dev          # http://localhost:5173
npm test             # all tests, on this computer
npm run check        # type check
npm run build        # static files in build/
```

The camera only works on `https://` pages or on `localhost`. Ways to get the page onto the phone:

- Push to `main`: GitHub Pages builds and serves it over https (how the reader test was reached before).
- Phone on a USB cable with `adb reverse tcp:5173 tcp:5173`, then open `http://localhost:5173` on the phone.

## Dock set-up, in short

1. Print `static/dock-template.pdf` at 100 % (the 40 mm line on it must measure 40 mm) and cut it out.
2. On `/dock`: start the camera, lay the template on the platform with the big mark at the end stop, tap "Find the template".
3. Take the template away, tap "Take the empty platform".
4. Put a card in, tap "Read". The green strips must lie on the card's code line; if not, move the card frame in the settings.

`node scripts/make-template.mjs` makes the template files again.

## Where things are

- `src/lib/sort/planner.ts`: card + mode + table → drawer. No browser needed.
- `src/lib/reader/reader.ts`, `card.ts`: the text reader (PP-OCRv4 through ONNX Runtime) and the free search.
- `src/lib/reader/dock.ts`: dock mode: reads only the strips where the code line can be, and the band with the card's name.
- `src/lib/reader/name.ts`: the name on the card as a second witness; "strict".
- `src/lib/reader/calibrate.ts`, `template.ts`, `plane.ts`: the template and finding it in a picture.
- `src/lib/reader/geometry.ts`: is a card there, crooked, short of the end stop, a second card peeking out.
- `src/lib/link/ws.ts`, `choose.ts`, `LinkAdvice.svelte`: the Wi-Fi line (WebSocket) and the words for the connect screen, see "iPhone" below. Wired into `/run`: the Machine list, the address field, the advice on the connect screen.
- `src/lib/link/`: the line to the machine. `link.ts` is the interface and the parser; `mock.ts` a pretend machine; `ble.ts` (Bluetooth) and `serial.ts` (USB) are written but have never talked to a board.
- `src/lib/run/session.ts`: one sorting run; `simulate.ts`: whole runs with faults; `inventory.ts`: what lies in which drawer, CSV.
- `src/lib/sort/passes.ts`: full order in several passes.
- `src/lib/reader/quality.ts`, `frames.ts`, `src/lib/bench.ts`: sharpness, glare, height advice; fresh camera pictures; the results text.
- `src/service-worker.ts`, `src/lib/update.ts`: offline app and its updates.
- `static/licences/`: notices for the text reader models (PaddleOCR PP-OCRv4, Apache-2.0) and ONNX Runtime (MIT).
- `src/lib/data/cards.json`: the card list (text only; data, not code: the code's licence does not cover it; its two sources are named in the file's `source` field). `prices.sample.json`: **made-up prices**, see `scripts/build-prices.mjs`.

## Tests with the real photos

`src/lib/reader/dock.test.ts` and `photos.test.ts` use the photos in `../test-photos/`, which are
not in the repository; without them these tests are skipped. The full table for dock mode:

```sh
PXMM=6,8,10,14,20 PLAYS=3 REPORT=1 npx vitest run src/lib/reader/dock --reporter=verbose
```

## The machine's lines

The words are those of `firmware/README.md` ("For the phone", "Bluetooth"); `src/lib/link/link.ts`
parses them. In short: connect, `pair <6 digits>` (asked once, kept on the phone, asked again when
refused), `home` once the owner has said the platform is empty, `sort ask [n]`, then for every
`card ready <n>` an answer `to <slot> <n>`. `card done <n> slot <s> | <ms> ms | <k> of <total>` books
the card. `PAUSED ...` shows the reason and a Resume button; a refused `resume` only shows the board's
words. A lost connection pauses; "Connect again" pairs anew and the owner presses Resume.

`src/lib/link/mock.ts` is a pretend machine that is as strict as the firmware and speaks its
words (taken from `firmware/src/sort_logic.cpp`, `sorter.cpp`, `console.cpp`): a 6-digit code,
wrong codes counted over all connections, lock-out that doubles, 30 s to pair; `home` refused in
a run, levelling by hand after power-on (`home level`); the card number in every `to`; card
numbers never reused; a card left on the platform is NOT taken off by `resume` (it pauses again);
the second pause after a stop in mid-feed; the board's own reject while the card waits and during
the tilt; a count taken back (`card undone`); a stop just after the card left (PAUSED first, then
"it is counted" and `card done` once the card stayed away, or "is NOT counted" when it is back);
the question "The card is gone from the platform ..." asked once at `resume` after a card that did
not leave; drawer counts with `DRAWER FULL`, `emptied`, `drawer`, `drawers`; the run number at the
end of the lines; no `card ready` for a card that arrives during `pause`; `count`; `status`
with cards per slot; protocol lines sent before ordinary
ones, ordinary lines lost with the "(Bluetooth: N lines lost ...)" note; a reset. It does not play:
the hub's corner calibration, `hub 0`, restarts that keep the servo angles.

`src/lib/run/simulate.ts` plays whole runs against it with random faults and checks every card
and every count; the connection is cut at random moments of the look, the tilt, the drop and the
next feed. In a browser: `/run?sim=7&cards=500`, driven by `e2e/sim-run.cjs` (needs
playwright-core and a built site served by `vite preview`; not part of `npm test`).

### Counts after a lost connection

After every reconnect (and when a sent card is followed by a new `card ready` without a `card
done`) the page sends `count`, then `status`. `count: <k> done, last card <n> slot <s>, slots
<c1> ... <c10>` names the one card that may be booked without its `card done` line; `status` says
whether the board still holds the run (an idle board: the run ended or was forgotten). The page
never books from a bare number.

### Drawer counts on the board

The board counts the cards per drawer since it was emptied and takes none above its limit (98 in
drawers 1-4 and 6-9, 48 in 5 and 10, settings `cap_a`, `cap_b`, `cap_margin`). The page's own
limit (sort page, 40 / 80 by default) comes first; the board's is the backstop.

- "I emptied drawer N" / "All drawers emptied" set the page's count to 0 and send `emptied <N>` /
  `emptied all`. Without a connection the word is owed and sent with the next comparison.
- Start asks "Are ALL drawers empty now?" when either side counts cards; only on OK are the
  counts set to 0 on both sides. It is never assumed.
- `DRAWER FULL <slot>: ... Card <c> still waits ...` (the board refused a `to`): the page pauses
  the board (`pause`), shows "Drawer N is full" with the emptied button, and Resume lets the board
  announce the same card again. A PAUSED line "Drawer N is full ..." (the board's own reject slot)
  is shown the same way.
- After every `status` (start, connect, reconnect) the board's `drawers: ...` line is compared with
  the page's book: where the board counts fewer (it forgets at power-off) the page sends `drawer
  <slot> <n>`; where it counts more, the page asks the owner (emptied, or tell the machine the
  page's number).
- Lines may end in `| run <id>` (`card done`, `card undone`, PAUSED, "Sorting ..."; `count:` and
  `sorter:` carry `, run <id>`): lines of another run are not followed.

The cross-test runs with the board's limits on; its storms set them to 7 and 5 cards for two
seeds of three, and one run of 60 cards fills drawers again and again.

The board's first-moves guard (`confirm plat`, `confirm gate`): until it is done the board
refuses to sort. The page then says "The machine's first-moves test is not done ..." with the
board's words, and sends nothing to get around it.

Not kept over a reload: an owed "emptied". Not tried on the board: all of it (emulator only,
`src/lib/run/drawers.test.ts`, and the cross-test).

### Three lists, and what puts a card into each (review round 5)

Every card that left the stack for a drawer is in exactly one of: a drawer list (the reject drawer
is one), or the red "look by hand" list. Rules in `src/lib/run/session.ts`:

- A drawer list gets a card only on the board's word for a card number of this run: `card done
  <n>`, or the card named by `count:`. A `count:` line is not believed before the board has
  confirmed the start ("Sorting ..." or the first `card ready`), and never for a card number from
  before this run. If `count:` and `sorter:` lines carry `run <id>` (asked of the firmware; read
  when present, before or after the other fields), lines of another run are thrown away.
- `card undone <n>` strikes card n only; a second copy does nothing. If that line is lost, the
  PAUSED text "is NOT counted any more" strikes the newest counted card below the PAUSED card's
  number, once per PAUSED line.
- The red list gets every card that was sent and never confirmed when: the board's count is ahead
  of the page's (the page then asks `count`; the answer or a late `card done` books it after all);
  the run is forgotten or a new one started; the run ends; the board restarted (seen in `status`:
  idle, another run number, or a card number below this run's).
- Late or doubled copies of `card ready`, `card done` and PAUSED lines are recognised and change
  nothing.
- A pause "did not leave" / "was leaving": the page asks the owner which it was ("I took the card
  off" or "the platform was empty, it fell: count it"); a plain `resume()` without either word puts
  the card into the red list.
- Reload: the card on its way, the cards a pause stopped, the two cards booked last and the red
  list are stored (`run-open-v1` in localStorage) at every change. After a reload the red list
  shows at once after Connect; the board's `card done`, `card undone` or (after taking the run
  over) `count:` line for those cards is still followed.

`src/lib/run/session.round5.test.ts` plays 40 runs of 40 cards (`STORM_SEEDS=4000` for more) with
4 % of the lines lost, 8 % doubled, 15 % late by up to 60 ms (so out of order), 3 % of the commands
lost, link drops, up to 3 board restarts and 4 page reloads per run, and checks the lists against
the pretend machine's drawers. 4,000 runs (160,000 cards): one run fails, where `card undone`, the
PAUSED line after it and then the board's memory (restart) were all lost: the page cannot know
that the card slid back. Not covered by anything: a card the board dropped by itself whose `card
done` and every later figure are lost.

### Against the real firmware

`src/lib/run/session.cross.test.ts` (built by the firmware side) drives this page's real run and
Bluetooth code against the real firmware sources on the computer:
`CROSS=1 npx vitest run cross` (needs a C++ compiler; `CROSS_STRICT=1 CROSS_SEEDS=200` for the
long storms). It is skipped in `npm test`.

### After the firmware's third review

The board's new and changed lines (firmware/README.md, "Third review") and what the page does with them:

| Line | The page |
| --- | --- |
| `RESTARTED at card <n> slot <s> (leaving\|tilted): ... \| run <id>` | card n goes onto the "look by hand" list with the board's word on where to look (gate open: drawer s and under the gate; gate shut: platform, or drawer s or a flatter one). The line is repeated with every `count:` and `status`: one entry stays one entry. A run that such a line cut off is never shown as "ended while the connection was down" |
| `Drop into slot <s> done: drawer <s> holds <n> cards now ...` | the board's drawer count is followed (typed at the cable; the page never sends `slot`) |
| `DRAWER FULL <s>: ... Not dropped. ...` | shown, no pause of the page's run (no card waits, no `PAUSED` follows) |
| gone-card question "... If it is in drawer <s> now (fell, or put there by hand): 'resume counted'. If it is back on the stack: 'resume' again." | answered from the button the owner pressed: "I took the card off the platform: resume" sends the second `resume` by itself; a plain Resume leaves the question on the screen with both buttons |
| `Card <n> is taken as lying in slot <s>.` then `card done` | booked by the `card done` line |
| `card done ... \| run <old id>` directly before `Sorting ... \| run <new id>` | booked by its run number into the entry of the run before (which waits on the red list) |
| `Not started: the saved settings are from older firmware ...` | shown with a plain sentence in front: done once at the cable, not from the page |
| a phone that never subscribes is disconnected after 30 s | `ble.ts` subscribes right after the connection, before anything is sent |

The pretend machine (`mock.ts`) speaks the same lines: `restart()` (the program restarts: numbers and drawer
counts are kept, the `RESTARTED` line comes with `count`/`status`), `reset()` (power off and on: nothing is
kept), the command `slot <s>`, the new pause texts.

What the owner reads is not the console's wording: `src/lib/run/words.ts` turns `'resume counted'`, `'resume'`,
`'emptied 4'`, `'to <slot>'` and "slot" into the names of the page's buttons and "drawer", only for showing;
every rule reads the board's own words. In pass 2+ of a full order the board's "back on the stack" is shown as
"lay it aside". The finished screen says "The run is over: n cards went into drawers, m of them into the
reject drawer" (the board's own "m rejected" counts only what it rejected by itself).

### Page and board must speak the same wording (`hello <P>` / `proto <B>`)

The board's lines changed their wording three times on one day, and the phone can show an older copy of the
page (it is kept for use without internet). So the page carries a number, `PROTO` in `src/lib/link/link.ts`
(1 = the wording after the third review; the firmware's is `PHONE_PROTO`). The check **fails closed**
(review 6):

- Right after every connection (after `paired`, or at once without a pairing code) the page sends
  `hello 1`. The board answers `proto 1` (a priority line; it also stands in front of `sorter:` in every
  `status`).
- Another number, or no answer within 2 s (firmware from before the check): no Start, no Resume, no
  "Go on with it"; the page says which side is older and what to do. A Start or Resume pressed while the
  answer is awaited waits with it and is carried out, or refused, when it is there.
- The board refuses `sort` and `to` over Bluetooth until a matching hello came on that connection
  ("Not started: the phone page ..."); the page shows that in plain words. A page from before the check
  therefore cannot sort either.
- The board's `ask_to_ms <n>` line (in `status`) is read: the page keeps a look inside 60 % of it and sends
  no answer after 85 % (6 s and 8.5 s at the default 10 s), and refuses to start below 4 s.

The number goes up by one on both sides together whenever a line the page reads changes its wording or
meaning. The pretend machine does the same as the board (`proto`, `needHello`).

### After review 6 (`REVIEW6.txt`): what was changed

1. **A sent card that no sensor sees is never "still there" by default.** `src/lib/run/pauses.ts` lists
   every reason the firmware can put into a PAUSED line (29 texts, `pauses.test.ts` reads
   `firmware/src` and fails on a text that is not listed, and on a listed text that is gone) with what
   it says about the card: `there`, `leaving` (the gate stood open: two buttons, as before) or `unknown`.
   A text the page does not know counts as `unknown`. At an `unknown` pause with a sent card the owner
   gets two buttons, "I took the card off the platform: resume" and "No card lay on the platform:
   resume"; the second puts the card on the red list ("may have fallen during the tilt, into this drawer
   or a flatter one"). After a reload at such a pause the card is on the red list at once. The lines the
   board prints under a PAUSED line (two blanks in front) are part of the pause text now; the trailer
   "'resume' goes on; a new 'sort' starts afresh." is left out.
2. **The run's number** comes from `Sorting ... | run`, `card done`, PAUSED and `count:` lines, never from
   `sorter:`. A `sorter:` line that answers a `status` asked before the start (the page asks one itself
   right before `sort ask`) is ignored for 5 s after the start: it describes the board as it was.
3. **One tab owns the run** (`src/lib/run/tab.ts`): Web Locks, or a heartbeat in localStorage where the
   browser has none. Any other tab says "The run is open in another tab", offers no Connect and stores
   nothing. The session log is written only by a tab that changed it.
4. **The stack list's word for an unsure card is OFF by default** (switch on the run page, pass 2+). It
   was not proven safe on real cards. What changed in the rule all the same: after cards taken on the
   list's word the count of sure reads begins at 0 again (4 sure reads between two such runs); a
   look-alike of the expected card and a printing in another set with the same name must be ruled out
   by the code line whether the list expects them close by or not; a card counted by hand from the red
   list goes into the order book and marks that pass, and the next pass's list then gives no word at
   all; a booking that arrives twice after a reload is piled once; if the expected card itself arrives
   right after a card taken as it, the page says so in red ("... is ANOTHER card"). The other half of
   the check (the pause when sure reads do not fit the list) stays on.
5. **The page keeps the pass number** (`src/lib/run/orderrun.ts`). No list to pick a pass from: one
   button "Start pass N of M" for what comes next, "More cards of pass N" behind a question that says
   when it is right, "Repeat pass N" and "Begin a new full order" behind questions under "A pass went
   wrong" (a repeat is refused with turned piles). A new order is begun only by its button or by the
   first pass 1, never because the drawer counts are 0. From pass 2 on a second check needs no book:
   the drawers the cards had in the pass before can only go one way through the gathering order; three
   steps back pause the run ("THIS STACK DOES NOT LOOK LIKE THE ONE PASS N-1 BUILT"). A pass left out
   and a pass run twice are both noticed by it (tests), the second only after some piles.
6. **Emptied by mistake**: "I emptied drawer N" and "All drawers emptied" can be taken back for 10 s
   (Undo; the board gets its count back with `drawer <s> <n>`). The question at Start is on the page
   with two named buttons; the first, in thumb reach, keeps the counts.
7. Smaller: Strict judges the weakest character over all looks of a card that named it; "Number only the
   cards of the session log" counts both printings of a card logged as "one of"; a run taken over after
   a reload gets the owner's settings; a warning when the stored log passes 1.5 million characters
   (the log still lives in localStorage: on an iPhone about 2.5 million fit, a full order of 3,000
   cards comes close; moving it to IndexedDB is open).
8. Logic that lived in the run page is in tested modules now: `booking.ts` (entries to log and order
   book, by-hand booking, same-drawer rule for twins), `orderrun.ts`, `tab.ts`, `pauses.ts`. The words
   shown to the owner are tested against the firmware's own sentences (`fwtext.ts` reads them).
   Still only in the page: which picture lines reach the list word (`listWord`), the camera look itself.

### After app review 1 (`model/audit2/APPREVIEW1.txt`, 2026-12-29): what was changed

The review ran the page against the firmware of that day with the board's lines typed from `firmware/src`. Its
findings, and what stands against each now (tests: `src/lib/run/review7.test.ts`, the firmware's own sentences):

1. **Numbering of a full order.** "Number the whole list again" / "Number only the cards of the session log" are
   locked while a run is going or paused and once a card of the order went through a pass (`orderrun.ts`
   `numberingLock`). Pass 1 stores a mark of the numbering (`numberingMark`); a later pass with another numbering
   is not started (a blocker says so). The way out is "Begin a new full order (pass 1)".
2. **`card long <n>`** (the board's `long_chk 1`) is read: that card goes to the reject drawer whatever was read, or
   stops the machine when no reject drawer is set. With the board's default `long_chk 2` the board pauses itself.
3. **A count taken back for a card that lies in its drawer** (the fall-back watch read a tail or a hand: `card undone`,
   then "After the drop a card is still seen"). The pause asks "Did a card fall back?": "I took the card off" (it went
   back on the stack) or "No card lay on the platform". After the second the card is on the red list with its
   drawer; if the board then asks "The card is gone from the platform", "count it" sends `resume counted`, and the
   board's second `card done` for that card is taken (only then: a late copy without that button still books nothing).
   The session log keeps the taken-back line and gets a new one.
4. **"Left at an unusual time", found next door.** The pause offers "It lies in drawer s: resume" and one button per
   neighbour drawer; the latter moves the line in the log and sends the board both drawers' new counts.
5. **Page loaded anew between the look and `to`.** The stored card is on the red list at once, as before. It comes
   off only on the board's own word: `count:` names an older card as its newest AND the board says "Resuming at card
   n+1, which still lies on the platform". Then it is sorted under the new number and nothing is left to count by hand.
6. **Resume with a card in the slot mouth** ("A card is still seen at the tilted platform ... Nothing moved."): the
   pause stands as before at once, with its two buttons; what that Resume had put on the red list comes off again.
7. **A lost PAUSED line.** On "(Bluetooth: N lines lost" and whenever the board says nothing for 10 s while a card is
   fed or dropped (`quietMs`), the page asks `status`. A board that stands paused is shown as paused ("the line saying
   why did not reach the phone"), the sent card is asked about like any card no sensor sees, and `count` is asked.
8. **"Nothing is paused." for a Resume** (the board went on by itself when the link came back): the page asks
   `status` and goes on with a board that runs; the next `card ready` is answered, nothing is stopped.
9. **`pause` crossing a `card ready`:** that card is not answered and not stopped; the board pauses with it lying
   flat. The panels "drawers may come out now" and "Drawer N is full" hang on the session's own flags
   (`requested`, `fullDrawer`), no longer on the message text.
10. **Cable with a stored pair code:** the board's "'pair <code>' is for the phone ..." counts as paired; hello, status
    and count follow as on every connection.
11. **CHECK text** of an earlier card (`left_chk 1`) no longer heads a later pause; it stays with its card in the log.
12. **A run until stopped ends as Finished.** The board cannot tell an empty stack from a bottom card that did not
    get under the gate (its feeder says "No card reached sensor 1. The stack is empty, or ..."), so it pauses "The
    feeder stopped". The page asks "is the stack empty?": "The feeder is empty: finished" (the board forgets the run,
    the page shows Finished with its counts) or "Cards are left: resume". The page does not decide this by itself.

Also: one count the board is ahead is charged to ONE unconfirmed card, not to every older one in turn (found by the
new bound on the red list in the storms: 78 red cards became 64 over 40 storms); "DRAWER COUNTS UNSURE" is shown as a
warning until the drawers are named; `PAUSED during the drop into slot n` (the console's `slot`) is no pause of a
sorting run; the machine's set-up is shown read only (shell, `ask_to_ms`, full-at numbers; everything else only at
the board's console).

Tests that could not fail, made real: board lines that are neither parsed nor listed in `src/lib/link/plain.ts`
fail the cross-test AND a unit test that reads `firmware/src/sort_logic.cpp` (`plain.test.ts`, no compiler needed);
`pauses.test.ts` scans every firmware source file; the cross-test is strict by default (`CROSS_STRICT=0` is the
only way to set wrong `count:` bookings aside or to let the test send `count` for the page); the storms bound the
red list by the number of things that can put a card there. The pretend machine says `card long`, the slot-mouth
pause and its refusal, the count taken back by the fall-back watch, "Cannot sort: ..." and the feeder's own stop line.

Left and right: the drawer map shows 1 to 5 on the left, seen from the phone's side looking towards the feeder. That
is the firmware's "1 to 5 = right-hand side seen from the feeder, looking the way the card travels" seen from the
other end, and `model/hub1` (back frame = docking face towards the feeder, front frame opposite).

### The browser check (`scripts/e2e/run-e2e.cjs`)

Walks through the BUILT pages in headless Chromium at 412 x 915: every page (console errors, width), runs in
every sort mode, a full order through all passes, pause / drawers out / stop / forget, every fault of the
pretend machine one at a time (also both kinds of restart), drawer full, a reload in mid-run and at a "did not
leave" pause, camera mode with Chromium's fake camera, offline reload, three simulated runs of 60 cards.
After every step it adds up: page drawers + red list against the cards that physically lie in the pretend
machine's drawers. It also fails when console wording reaches the screen.

    BASE_PATH=/tcg-card-sorter npm run build
    npm run e2e                 # all; exit code 1 on a defect
    ONLY=faults npm run e2e     # one part: pages, connect, modes, passes, pause, faults, full, again, reload, settings, offline, sim

The script serves a copy of `build/` itself. Playwright is not a dependency of the app and stays outside it;
the head of the script says how to install it elsewhere and how to name the place (`PW=...`, `CHROME=...`).
`E2E_OUT=<folder>` moves `results.txt` and `shots/`. All parts together take about 6 minutes on two
processor cores. The record of the run after the changes below: `scripts/e2e/results-after-fixes.txt`
(`results.txt` and `shots/` are the first run, before them).

What its first run found, and what was changed (2026-12-24):

1. "Forget this run" at a "did not leave" pause: the card may have fallen since. It goes onto the red list now.
2. A board restart without a pairing code: nothing asked the board after "Connect again". The page now asks
   `count` and `status` at once (`afterConnect`), says that the run is gone and shows the card in red before
   the owner presses anything.
3. A reload during a "did not leave" pause, the board idle or in another run afterwards: the held card goes
   onto the red list at the first `status` answer.
4. "I took the card off the platform: resume" needed two presses: one now (see the table above).
5. Camera mode: the first card could wait for the text reader to load, longer than the board's 10 s. Start is
   blocked until the reader has loaded and run its self-test, and a look that is still running at 8.5 s is
   left behind: the machine is stopped with the reason (before, the limit was only looked at when a look ended).
6. Texts: a jam is headed "No card arrived" and asks for no card to be taken out; no "back on the stack" next
   to "lay it aside" in pass 2+; one finished line; the red-list entry says first why to look, then why that
   drawer; "check" in the session log stands apart; "Save as CSV (n rows)".
7. `/sort`: the full-order table scrolls in its own box, the page is 412 px wide.
8. Found on the way: with the pretend camera the stack check of pass 2+ ("the stack is not in the order the
   page built") raised a false alarm, because the pretend camera names random cards. The check is given to
   the real camera only.

### Firmware after its third review (2026-12-29, evening): the new lines

| Line of the board | What the owner sees | What the page does |
|---|---|---|
| `Cannot sort: far_chk is 0. ... Nothing started.` | the board's words | start or Resume refused; a pause stands as before |
| `WARNING: far_chk 0 (far_off_ok 1): ...` (also the `slot` and hand-feed variants) | a red warning on the run page: the far reading is off, look into the pipe after every pause | kept until the next Start or Resume |
| `A card is still read at the platform. ... then 'resume'. Nothing moved.` | the board's words above the pause | Resume refused; the pause stands with its question and buttons, nothing goes to the red list |
| `STOPPED while the servos went level (no run is going on): ...` | the board's words | no pause; Home is asked for before the next start |
| `RESTARTED during the drop into slot <n>: ...` | a note: a single drop typed at the console, in no count of this page | no red list; gone when the next run feeds its first card |
| `A card was on its way when the run stopped ... then 'slot <n>' again. Nothing moved.` | shown as said | console only (`slot`), the page never sends it |

After pairing over Bluetooth the page now asks `status` also when it has no run (before: only `hello`), so the
restart note, the drawer counts and the set-up lines arrive without a Start.

Two faults of the lists found by storm seeds beyond the 40 of the suite (200 to 319) and fixed: a surplus of the
board is charged first to the newest card that was sent and never confirmed (before: to an older closed one, which
hid the next lost `card done`); the pause "The card that moved before the gate opened is not seen" puts the card
sent last on the red list at Resume also when its first PAUSED line was lost. Seed 294 is closed by the owner's decision (see below).

### Storms on new seeds (2026-12-29, evening): what they found and what was changed

Decision on seed 294: a `card undone` is always followed, also for a card of a run this page has already put away
(a new run was started here and the board still stood in the old one). The row leaves that run's list (session log
line: "count taken back after the run ended: a sensor read the card again"), the card stands on the red list with
its drawer, and the owner is asked as for any taken-back count (`SortRun.pastBack`, `booking.takeBackPast`).

Classes of faults found by seeds outside the suite's 40 (`scripts/review7/storms.sh <first> <batches>`), all fixed:

1. The board's surplus ("one card more than this page") was charged to the wrong card, and that charge then hid the
   next lost `card done`. Now the newest unconfirmed card is the first suspect, a card that was open at a reload
   explains the first surplus, and a charge that a later booking explains is dropped (on a figure that is not older
   than one seen before, and without the card that drops right now).
2. A count taken back whose lines never arrived: `card undone` and its PAUSED line lost with the link (the first
   `count` answer after the reconnect is one below the page's count and names the card before), `card undone` lost
   but the fall-back pause names its card as NOT counted, the pause "is back on the platform" with the `card done`
   of that card lost too (no OTHER card's count is taken back for it any more).
3. A taken-back count that nobody answered: stored on the red list over a reload, kept open over a pause that never
   arrived, red list when the run ends or the board feeds the next card. A `card undone` for a card that was not
   booked here no longer takes it off the red list by itself (with the fall-back watch the card may lie in its drawer).
4. A pause about a card that may have left ("is not seen", "gone from the platform", "did not leave", slot mouth)
   after a link loss: the card it names goes to the red list at Resume also when no card was in work here.
5. After a reload: the page's count of the run is stored, so a card the board counted while the page was away shows
   as a surplus; a run taken over is taken under the number the board names, not under a stale stored one (before,
   every card of such a run went to the red list).
6. An old question ("did you take the card off?") no longer clears a card of an earlier run from the red list.
7. A `card done` that arrives AFTER the pause "this card was NOT counted" of the same card (its `card undone` lost):
   booked and taken back at once. The card such a pause names is never charged with the board's surplus.
8. The board's line "No corner sensor sees the card now. It may have FALLEN during the tilt" without its PAUSED line:
   the card sent last goes to the red list.
9. A start (`sort ask`) that never reached the board while the board went on with the run it held: its count is far
   above this page's, the run is treated as taken over (before, one card after the other went to the red list).

10. Seed 5029: `card undone`, its pause and the "Resuming" after it all lost while the link stays up. Whenever the
    board's newest line (a `card done` or PAUSED line of the highest card number) names fewer counted cards than this
    page has booked, the page asks `count` itself and compares drawer by drawer: each drawer where the page has more
    loses that many rows (first the card whose next card number never came here, then the newest), and those cards go
    to the red list with their drawer. At "Forget this run" and "Finish" the board's last `count` answer is used the
    same way, once the board has said "The paused run is forgotten" (a restarted board answers 0 and 0 and never says
    that). Not for a run taken over after a reload: the page does not know that run's drawers from its first card.
11. The card a standing pause names as not gone ("did not leave", slot mouth, not seen) is never charged with the
    board's surplus: the older card whose `card done` was lost is.
12. The owner's answer at a pause about a LATER card settles nothing about a card whose count was taken back before
    and whose own pause never came: that card goes to the red list.
13. The board's own reject drawer (level 6): the board's line "card N ...: rejected into slot S" makes the card known
    here before its `card done` (which may be lost); a `count` answer that came before the start line is kept and
    booked once the run is confirmed; a reject while the page was loaded anew is booked when the run is taken over;
    the last card of a counted run whose `card done` was lost or came after "Run finished" is booked where the board
    put it.
14. A pause that comes before the card is dropped at all ("No slot was named", crooked, measured long, drawer full)
    names a card that waits on the platform: never charged with the board's surplus either.
15. After a reload: one card fewer than the page knew before (its newest booking was taken back meanwhile: red list);
    the card the owner had just said "count it" about, unconfirmed, is stored on the red list; the card of a "did not
    leave" or slot-mouth pause that was held over the reload goes to the red list when the board feeds a later card
    without counting it.
16. A lost `hello` (the board refuses the card's drawer with "the phone page sent no 'hello'"): hello and the drawer
    are sent once more, instead of one refused card after the other.
17. After a run was taken over, a card charged with a surplus kept its charge only by chance; the charges of the page
    before are dropped at the take-over and built anew from the board's count.
18. The connection drops while a card is on its way, the board feeds on without counting it and its pause line is
    lost: that card goes to the red list (unless the board says it still lies on the platform, or the owner took it
    off).
19. The board's "Card N is taken as lying in slot S." books the card there (marked as assumed).
20. A board paused at a sent, unconfirmed card with no reason this page has seen (`status` only): the card is held
    and asked about, as after a "did not leave".
21. Level 6, the board's own rejects: one dropped while the page was being loaded anew is booked from the `count`
    line of the taken-over run (exactly one card more, a newer card number than any sent); a `card done` with this
    run's number below the card floor of the run before (board restarted, counts from 1 again) lowers the floor
    instead of being thrown away.
22. A second copy of `card undone N` reached back to an OLDER card that had the number N before a restart; only the
    newest entry of that number is taken back.
23. The red list keeps the cards of earlier runs, whose numbers come again: "Resuming at card N, which still lies on
    the platform" took a card of an EARLIER run with the number N-1 off the red list (seed 5108, level 5). Only a card
    of the running run is taken off now.
24. A pause that cannot say where its card is ("not seen", "did not leave") arriving AFTER the Resume it should have
    stopped, and the board feeds on: the card goes to the red list when a later card is announced.
25. "Count it" said, the line lost, and then a plain Resume (seed 6243, level 4): the owner's word was forgotten and
    the board went on without the card in its count. The card goes to the red list for its drawer.
26. A `status` answer from before a `card undone`, arriving after it (seed 11312, the default storm): its older,
    higher figure charged an old card with a surplus that was none, and that charge then hid the next lost
    `card done`. The figure of before an undone is not compared when it comes in a `status` line.
27. `card done N` and `card undone N` both lost (seed 7387, level 2): the line under the pause, "Card N was counted
    into drawer D before this; that count is taken back", is followed as the `card undone` would be.
28. A run forgotten on the page while the board never got the `drop`, then taken over again (seed 7396, level 4): a
    card of the red list that the board then counts is booked from the red list, not as a nameless second row.
29. The board's own reject whose `card done` was lost and whose count was taken back (seed 7192, level 6): the red
    list sends the owner to the drawer the `card undone` line names, not to the one the page had asked for.
30. The board's own reject of a card this page had sent elsewhere, its `card done` arriving after "Run finished"
    (seed 8096, level 6): booked in the drawer the board names.
31. Stop while a card was leaving, `card done` lost (seed 8385): the board's "Card N had left for slot S before the
    stop: it is counted." books the card (marked as assumed).
32. `card undone` while the page is not in the run (loaded anew, not taken over yet; seed 8151): red list at once.
33. The figure in a `card done N` line (and the last card of a `count:` line) cannot hold a newer card (seed 13499,
    the default storm): the allowance for "the card on its way" hid a lost `card done`, and the surplus was later
    charged to the wrong, newer card. Such a figure is set only against cards up to N.
34. "Count it" never answered, then "Forget this run" or "Finish" (seeds 9390, 9252): the card goes to the red list.
35. A run forgotten on the page and taken over again: its booked cards stay findable (`putAway`), so that a
    `card undone` of that run still takes the row back (seed 20019).
36. The board's own reject whose `card done` comes before the start is confirmed here (seed 20264): kept with its
    run number and booked once that number is this run's; a card floor from the run before is lowered.
37. The fall-back pause about a card this page sent and has no word on (seed 20289; `card done`, `card undone` and
    the line under the pause all lost or late): the card is marked as not counted from the PAUSED line alone, so a
    plain Resume puts it on the red list and a page loaded anew still knows it.

Two things the page cannot know (the storm sets them apart and counts them among the causes): (a) the board
rejects a card by itself while the connection is down, or the line is lost, and then the power is cut (level 6,
seed 5152): the card lies in the reject drawer and is in no list. (b) The board takes a count back, neither
`card undone` nor the pause's words arrive, and then the power is cut (seed 14032): the page keeps the row of a
card that went back on the stack. In both cases the board's count is gone with the power.

The storm's reload now connects as the run page does (`afterConnect`: hello first); before, the reloaded page never
said hello and the mock refused every card, which lengthened the storms and filled the red list for nothing.

`STORM_LEVEL=<n>` (`scripts/review7/wide.sh`, `stats.sh` shows what a level really did) widens the storm; each level
holds the ones below, none is part of the suite's 40 seeds: 1 (= `STORM_WIDE=1`) slot mouth, tail read, long card,
warm restarts, the owner's Pause; 2 an owner who presses Resume without touching anything, pushes the card into its
drawer and says "count it", or answers wrongly (the cards lied about are left out of the checks); 3 Stop, "Forget
this run", "Finish" at random moments; 4 Stop in mid-cycle (card just left, card comes back), a Resume refused
because a card is still read at the platform; 5 runs with a count and drawers that fill up (`emptied`); 6 far_chk 0
with far_off_ok 1, long_chk 1, left_chk 1, the board's own reject drawer.

State 2026-12-30, 00:02: on fresh seeds the last round was clean at every level (default 16000 to 16599, 600
seeds; levels 1 to 6 seeds 40000 to 40399, 400 each). The five rounds before it each still found 1 to 5 new seeds
in about 3000, so more rounds will find more; the round files are `scripts/review7/h-*.txt` to `o-*.txt`.

What the storm still cannot produce (compared with `firmware/pctest/walk_sort.cpp` and the firmware's console walk):
everything runs against `mock.ts`, not the firmware, so a card behaviour the mock has no hand for does not occur: a
card that hangs under the gate bar, one read far for a while after it left (only the refused Resume is there), a
card that falls back and STAYS in the pipe over several cards; `slot <n>`, hand feed, `servo cal`, `home force` and
settings typed at the console during a run; fallback_ms, close_k and far_chk 0 without far_off_ok (start refused);
full-order passes (pass 2+ with the expected stack); the pairing guard and a wrong code; two phones. The cross test
against the real firmware covers several of these one by one, but not in random order.


### Following the firmware's fourth and fifth review (commit c245e78; 2026-12-30)

The page, the pretend machine and the tests follow the firmware as committed at c245e78 (reviews 4 and 5). The text
tests read `firmware/src` of the working tree; `FW_SRC=<path to a firmware/src>` points them at another copy
(`src/lib/run/fwtext.ts`), and the cross run takes `CROSS_HOST` and `FW_SRC` the same way.

What changed on the page:

- **Left at an unusual time.** The board no longer counts such a card before its pause. The page shows the pause with
  the question where the card is: "I took it out" (plain Resume), "It lies in drawer n: count it" (`resume counted`),
  and one button per neighbour drawer named in the CHECK line (`SortRun.countElsewhere`: the board counts its own
  drawer, then the list and both drawer counts follow the owner; a `card done` for the board's drawer that arrives
  after that does not move the card back, a fault the new test found).
- **Read at the platform again.** The card counted last is watched until the next one lies flat. `card undone n` and
  "PAUSED at card n: Card n is read at the platform again: it is NOT counted any more" take card n off its list (the
  pause names the card itself, no longer the next one).
- **A corner sensor read something (review 5).** A reading in a pause, or within 30 s after "Run finished" (the run is
  open again on the page, paused), changes no count: it may be a hand. At Resume the board takes the count back if
  the card is still read; if nothing is read it asks "Did you take a card out of a SLOT MOUTH or the PIPE?". The page
  shows that question with two buttons (`SortRun.placeAsk`, `answerPlace`): "No card came out ...: it stays counted"
  (`resume counted`) and "I took a card out ...: take its count back" (`resume`; the `card undone` that follows is
  then no card to look for). After "Run finished" no other card was in work, so there the page says that a card
  taken off the platform is that card too; the board's own text says "a card you took off the platform is NOT
  meant", which fits a pause with a card in work only.
- **A second card came in** (sensor 1): a pause of its own, nothing booked; the board refuses `to` and the first
  Resume (once, with its question whether EVERY card is out), the page shows that and the pause stands.
- **No run without a known card length (review 5).** "Cannot sort: the usual card length over sensor 1 is not known":
  the page says what that means and what is done once at the machine's own console, in the board's own order
  (`feed 5` with single cards, `long set`, `save`; `LENGTH_UNKNOWN` in `words.ts`). The page sends none of these.
- **Limits per drawer (review 5, `cap1` .. `cap10`).** The board pauses with "Drawer n is full" before it tilts. The
  page shows the board's limit of every drawer under "The machine's set-up" and can change one while the machine
  is paused or not sorting (`SortRun.setLimit`: `set cap<n> <k>`, `save`, `drawers`; the board's answer is shown).
- **Reworded lines** (pipe and slot mouth named everywhere): tables in `pauses.ts`, `plain.ts`, `link.ts`; in pass 2
  and later every "back on the stack" still reads "lay it aside" (`words.ts`).
- **A command typed at the board's console during the page's run** (`slot 3`, `feed`): the board refuses it, and the
  page no longer takes that refusal for an answer to itself (before, between two cards, it went to "paused" while the
  board ran on).
- **A PAUSED line's count is never charged to the pause's own card** (storm seed 51300, class 38): after a Stop the
  card that had just left took the charge of an older card whose `card done` was lost; that older card lay in its
  drawer and came into no list.

- **Storm classes 39 to 46** (all from the new cases; each was a card in a wrong list or in none):
  39 a late "Run finished" after the run stood open again was taken for the end (seed 54262);
  40 page loaded anew at the unusual-time pause, the card stored as held instead of "to look for" (54339);
  41 the unusual-time pause and its question both lost: the CHECK line alone now puts the uncounted card on the red
  list when the board feeds on (54110);
  42 "I took a card out" takes the row off at once, not only at the board's `card undone` (54277, board switched off);
  43 "The card is gone from the platform" about a card booked here, with one card fewer on the board: its lost
  `card undone` is followed (54175);
  44 the run forgotten while the board's doubt stood: the card goes to the red list (54344);
  45 "count it" unconfirmed and the board switched off: the run no longer ends as "finished" over it (55183);
  46 the storm's owner answers the new question truly (a card that came back and was taken off IS the card meant).

The minimum leave times (`gone_ms` and its two sisters), `coast_ms` and `close_ms` are settings of the console; the
page reads no line of theirs.

The pretend machine (`mock.ts`) says the new lines and has new faults: `fallLate` (the counted card read again
before the next feed, or a reading after the run ended), `hand` (the share of those readings that is only a hand),
`second` (a second card behind the one in work); all three are part of the storms from level 1 on, with an owner who
answers the new question truly. It has `caps` (limits per drawer) with `set cap<n>` and `save`, a `feed` command
(refused in a run and at a pause) and `handOver()` for tests.

State 2026-12-30, about 11:00: last round on fresh seeds (levels 1 to 6 seeds 56000 to 56399, default 20000 to
20599): 1 seed of 3000 left (56000 at level 6). Known open seeds of the rounds before: 55317 (page loaded anew while
the board's doubt stands, then the board switched off: the card stays in its drawer's list), 55331 (count taken back
and the board restarted at once), 54092 and 55224 (a card of the board's own reject at a restart: it IS on the red
list with its drawer, the storm's settling does not find it), 55139, 55318, 55344, 55051 (not looked at).

Firmware of 2026-12-31 (gate 103 at slots 1 and 6, settings version 9: nothing for the page): the question after
"Run finished" now reads "A corner sensor read something after the run. Card taken from the PLATFORM, a SLOT MOUTH or
the PIPE?" (`placeAsk.afterRun` follows the text; table key in `pauses.ts` is the part both wordings share); `slot n`
typed at the console over a paused run is refused by the board ("A run is paused: ..."), the page keeps its pause and
its words, the pretend machine says the same line; the hint "Make sure the platform itself is empty too" is shown as
it is.

Not covered: the second card after a stop ("the SECOND card, or card n come back") is shown as the board's line only. The pretend
machine's default limits stay at 98 per drawer, not the firmware's 6 and 12 of the table rig.

### Following the firmware's sixth review (2026-12-31)

After a power cut in a run the board calls its drawer counts unsure and refuses every start ("Not started: DRAWER
COUNTS UNSURE since the power cut (drawer ...)") until each drawer is named. The page stops idle with plain words and
two buttons: "I emptied all pockets" (`emptied all`, the page's drawer lists are emptied too) and "These counts are
right: tell the machine (drawer 1: 3, ...)" (`drawer n N` for every drawer the board still calls unsure, from the
page's own lists). After the answer the start is sent again by itself. Nothing is sent before the owner's word:
`SortRun.nameUnsure()` is called only from those buttons, and the page no longer sends its own count by itself when
the board counts fewer cards in a drawer than the page (before: "the board has forgotten, the page's book is sent");
both numbers are shown with the buttons "Drawer n is empty now" / "N cards lie in it: tell the machine". Only an
"emptied" the owner pressed without a connection is still sent later. One named drawer ends the warning for that
drawer only (`unsureDrawers` follows "Still unsure: drawer ...").

`servo cal: WAITING. Drawer n holds N cards, its limit.` (typed at the console) is shown as a wait with what to do
(`servoCalWait`), it ends with `servo cal: goes on.` or any other `servo cal:` line. "Not changed: card n left for
drawer d just before the stop ..." after `emptied` / `drawer`: the line is sent once more 1.2 s later. The card-length
refusal names the new order (`set hub 0`, `feed 5`, `long set`, `set hub 1`, `save`). The second-card hint with two
numbers and the gate-trim refusal are shown as the board's lines. The pretend machine refuses starts after `reset()`
in a run in the same words; the storm's owner confirms the page's counts; the cross cases `poweron` answer and
finish; the browser run (faults) presses the counts button after each board reset. Not pressed in a browser run:
"I emptied all pockets" (unit and cross drive `nameUnsure(null)`).

## Every way to a wrong drawer, and what stands against it

| # | How it could happen | Guard |
|---|---|---|
| 1 | The code is misread as another real card | Only codes of cards in the list count (for Radiance also only with a set size printed in that set); a plain number needs its "/total"; a code line read with too little certainty is no code (`minConfidence`, `minChar` in `dock.ts`); two looks must name the same card, and every other look cuts the strips larger and coarser, so they are two readings and not one twice (`variant`); the name on the card is read once per card and a name that belongs to another card rejects it (`name.ts`, setting "Check the name"); setting "Strict" rejects a card with a look-alike code unless every character was certain or the name was confirmed. Measured: see "Certainty and the name check" below. Not covered: a card whose name line cannot be read (foil glare) AND whose misread code passes both cuts with certainty. |
| 2 | The card is not in the list, or not read | Reject drawer; with reject drawer 0 the machine is stopped. Never a sorted drawer (`planCard`, tested). |
| 3 | A slow look ends after the board gave up, and its answer hits the next card | Every `card ready`, pause, stop, resume and lost connection makes older looks void (`turn` in `session.ts`) and ends them early (`wanted`); `to` carries the card number; a card may be looked at for 6 s (`budgetMs`), then it goes to the reject drawer while the board still waits (its limit is 10 s); a look that ends later than 8.5 s sends nothing but `stop`. |
| 4 | The card is swapped or moved during a pause | After a pause nothing is sent; `resume` announces the card under a new number and it is looked at afresh. |
| 5 | The camera stalls and shows the previous card | Every look waits for a picture the camera TOOK after the look began (`captureTime`; without it, one shown 300 ms later), so pictures that waited in the pipeline are passed over (`frames.ts`); none within 1.5 s stops the machine. |
| 6 | The board drops into another slot than asked | `card done` names the slot; a difference stops the run and names both drawers. |
| 7 | The card leaves the platform at an odd time (may have gone next door) | The board's `CHECK drawer` line: shown big with the drawers to look into, kept in the log and the CSV. |
| 8 | Lines lost or overtaken over Bluetooth, or the connection drops while a card falls | Lines are joined at the new-line sign. Only the board's own word books a card: its `card done` line, or, after every reconnect, its `count:` line, which names the newest card that counts and its slot (`count: <k> done, last card <n> slot <s>, slots ...`). The page books exactly that card and no other; an entry that was sent and never confirmed is closed at the next `card ready` (its `to` did not arrive, the card comes again under a new number), never booked from a number. A card the board dropped by itself meanwhile is booked from the same line. Counts that still differ are shown in red with the drawers. A count taken back (`card undone`) is taken back in the list and the log. If the last card fell while the link was down, `count` and an idle board end the run on the page. |
| 9 | The card lies crooked, short, or a second card peeks out | Lies-right check before reading. It needs the empty platform from the dock set-up: with the real machine the run does not start without it. A fault counts when two steady looks show it (one shaky picture does not stop the machine). Crooked: stop, or reject drawer if set so. A double: always stop. Inside a run only the strips are read, never the whole picture (which could find another card's code). |
| 10 | Two cards exactly on top of each other | NOT caught by the phone. Owner's decision for now: accepted. |
| 11 | A drawer is full and the card bounces | A card for a full drawer pauses the machine ("drawer N is full", the card stays on the platform); capacities are set on `/sort`. Tiles turn amber at 90 %. |
| 11a | A drawer is pulled out while the machine runs (there is no drawer sensor; the card is lost or lands elsewhere) | "Pause / take a drawer out" sends `pause`; the page says "Wait" until the board's `Paused on request` line, only then "drawers may come out"; "I emptied drawer N" resets and logs the count; resume only after confirming all drawers are back. A full drawer goes the same way. Not enforceable: the owner pulling a drawer without pausing. |
| 11b | The picture shakes after a servo step (the arm is soft) and a blurred frame is misread | Two looks only agree if the picture did not move between them (`steady`, 48 × 64 grey copies, limit `MOTION_LIMIT` is a guess until measured on the arm). Costs about the shake time per card: 2 looks without shake, 4 with 0.5 s, 6 with 1 s (emulated). |
| 11c | An answer reaches a board that paused meanwhile | The page sends no `to` once it asked for a pause or saw PAUSED; the board refuses one anyway ("... the run is paused") and the page then only shows that. |
| 12 | A number that is no drawer | Only whole numbers 1 to 10 are ever sent (`session.ts`, tested); the board refuses others too. |
| 13 | The sort mode or the pass is changed in mid-run, or forgotten by a reload | Both are locked while a run is paused; the pass and the run's settings are stored and come back after a reload; the "new version: reload" offer hides during a run and never reloads another tab. A card announced in a run this page did not start (page reloaded, run resumed with the button) is NOT answered: the machine is stopped and the page offers to take the paused run over or forget it. |
| 14 | Broken tables (ranges the wrong way round, no ranges, value lines not rising) | Start is refused with the reason. |
| 15 | Sorting by value with made-up prices | The built-in price list is a SAMPLE; with a real machine, value mode will not start until a real price file is built. |
| 16 | Pretend camera with the real machine | Asks first, and a red line stays on the page: the drawers are random. |
| 17 | Another board, or another phone | Pairing code; one phone at a time. |
| 18 | Full order: the place numbers change between passes | Pass 1 fixes the numbering (the whole list as it is then, or only the session log's kinds) and stores it; a new card list between passes cannot shift it; a later pass without stored numbering does not start. A card outside the numbering is rejected. Piles gathered in the wrong order give a wrong ORDER, not a wrong drawer: the page shows how to gather after each pass. |
| 19 | The phone sleeps or the page goes to the background | Screen wake lock; if it happens anyway the board's timeout pauses and guard 3 applies. |
| 20 | A foil is priced as non-foil | Value mode setting "foil unsure": such a card goes to the reject drawer by default. |

| 21 | The page tilts a card the owner is taking off | `card ready` is answered only in a run this page started or took over, in a state that expects a card, not while it waits for a pause, not with the link down. After the page said "take the card off" (stop, late look) it sends no `to`. |
| 22 | The camera's zoom or picture shape differs from the dock set-up | The zoom is stored with the set-up and set again at Connect; a picture of another shape stops the machine with the reason. |
| 23 | The graphics chip computes nonsense without an error | At loading the reader reads a painted line ("OGN 123/298"); if the graphics chip gets it wrong the processor is used. The run page shows which one runs. A chip that fails in mid-run stops the machine; the next look runs on the processor. |
| 25 | The board restarts (power dip, watchdog) while a card drops | The card falls and nobody counts it; neither side can know. The page then names the card and its drawer in red ("Look into drawer N by hand"), keeps it out of every drawer count, and books it only when the owner says it lies there. After a power dip the board's Bluetooth stays off until it is switched off and on; the page says so when "Connect again" fails. |
| 24 | The board is switched off and on (servos limp) | `home` alone moves nothing then: the board asks for levelling by hand, the page shows that step and sends `home level` only on the owner's word. |
| 26 | Twins: "039" read for "039a" (or "302" for "302*"). Same name on both, and the reader loses the small mark while sure of every other character | The name is no witness between twins and no longer switches Strict off for them. Twins that go to the same drawer: taken, noted in the log as "one of" both ids (column `one_of`). Twins that go to different drawers (value, full order, rarity where they differ): taken only if the place after the number was positively seen to hold a mark or to be empty, in both looks (`src/lib/reader/mark.ts`); otherwise reject drawer. Measured on RENDERED text, which is not a photo: main sweep 11 wrong of 4,235, all twins, all 11 rejected (different drawers) or noted as one-of (same drawer) when run again; 360 twin cards under blur 2 / glare 3 / jpeg 3 / clean: 17 wrong before, 0 after. See below. |
| 27 | A drawer is filled a second time | The board counts per drawer and refuses at its limit (`DRAWER FULL`); "I emptied drawer N" now tells the board too, Start asks whether all drawers are empty, and the counts are compared after every `status`. See "Drawer counts on the board". |
| 28 | Full order: the owner follows the page and still gets a wrong order (reject pile on the stack, part-piles the wrong way, top part of a big stack first, settings changed between passes) | The gathering steps name every drawer and each of these cases; reject drawer and "piles are turned over" are locked between passes. See "What the owner is told between passes". |
| 29 | Full order: the stack is not the one the page built (piles in another order, a pile turned or left out) | From pass 2 the page knows the stack card by card: three sure reads in a row that fit nowhere pause the run with "THE STACK IS NOT IN THE ORDER THE PAGE BUILT". |
| 30 | A card taken on the list's word is another card | Only with 4 sure matches before, evidence that fits the expected card and rules out the cards expected within 3 places, at most 2 in a row, never a card with a twin. 0 wrong words in 392 tries on rendered cards; not tried with a camera. |

## Twins, measured (rendered text, not photos)

349 of the 1,577 printings are in 174 families that differ only by the mark after the number:
131 families "039" / "039a", 41 "302" / "302*", one "a" / "b", one with all three. The marks in the
list are exactly `a`, `b` and `*` (`VARIANT_MARKS`, checked by a test).

`mark.ts` reads just the number part of the line a second time, stretched to twice its width, and
measures two things that do not depend on the reader recognising the mark: the room between the
number's digits and the digits after the slash (in digit widths, beyond the three digits), and
the ink between them (in digit inks). "absent" needs both below a limit and no mark in either
reading; "present" needs both above and the same mark in both readings; anything else is unknown
and counts as no evidence. Where the family has a star, "absent" needs more margin.

| | room | ink |
|---|---|---|
| rendered, no mark (179 looks) | 0.13 to 0.85, middle 0.50 | 0.07 to 0.82 |
| rendered, "a" (116 looks) | 1.06 to 1.96, middle 1.50 | 0.98 to 2.20 |
| rendered, "*" (20 looks) | 1.00 to 1.36 | 0.49 to 1.45 |
| real photos, no mark (21 looks at 7 photos) | 0.63 to 1.29 | 0.39 to 1.01 |
| real photos, "a" with slash (3 looks at 1 photo) | 1.59 to 1.89 | 1.32 to 1.46 |
| limits: absent at most / present at least | 1.0 / 1.1 (star family: 0.8 / 0.95) | 0.9 / 0.95 (star: 0.7 / 0.45) |

`node scripts/sweep/run.mjs twins 360 1000` (`scripts/sweep/twins.txt`): 360 cards from the twin
families, in turn blur 2, glare 3, jpeg 3, blur 2, clean, blur 1 + jpeg 2 at 8 px/mm:

| | right | one-of | rejected | wrong |
|---|---|---|---|---|
| before the rule | 312 | - | 31 (8.6 %) | 17 |
| rule, twins in the same drawer | 251 | 68 | 41 (11.4 %) | 0 |
| rule, twins in different drawers | 251 | - | 109 (30.3 %) | 0 |

So for twin cards in these hard conditions the rule costs 2.8 points more rejects when the twins
share a drawer and 21.7 points when they do not; clean pictures: 0 before, 1 or 2 of 60 after.
The mark's place was judged 721 times: 559 right, 162 unknown, 0 wrong. The 11 wrong cards of the
main sweep, run again one by one: all 11 rejected with twins in different drawers, all 11 noted
as one-of with twins in the same drawer.

What this does not show. Rendered text is not a photo: the font is Arial, not the cards' own, and
real print is set wider (table above), so on the real photos only 5 of 21 looks at cards without a
mark said "absent" and 16 said unknown; none said "present", and the 6 looks at real "a" cards (3
of them at a rune, measured by the room after the number: 1.43 to 1.55) all said "present". With the limits as they
are, most twin cards WITHOUT a mark would go to the reject drawer in value mode or full order on
the real machine. No real card with a star has been photographed. The limits must be measured
again on real cards (with "a", with "*", and their plain twins) before this is relied on; for
runes ("R02" / "R02a", no slash) the room after the number varied from 0.15 to 2.25 on rendered
cards without a mark, so those mostly come out as unknown.

## Certainty and the name check, measured

On the 12 sample photos, each put into a made-up dock both ways round at 3 positions and at 8, 10,
14 and 20 px/mm (288 reads; `PXMM=8,10,14,20 PLAYS=3 REPORT=1 npx vitest run src/lib/reader/dock`):

| | |
|---|---|
| Codes read right / wrong | 285 / 0 (3 unread) |
| Right codes refused by the certainty limits (0.8 line, 0.3 character) | 0 (lowest seen: 0.88 and 0.40) |
| Second, different cut of the strip: same card / nothing / another card | 274 / 11 / 0 (10 of the 11 at 8 px/mm) |
| Name on the card: confirmed / not seen / speaks against the right card | 260 / 25 / 0 |
| Time of the name check | about 560 ms per card on a busy computer (once per card, after the code) |
| "Strict" would reject | 13 of 288 (4.5 %): cards with a look-alike code, a character below 0.9 and no name read |

What this does NOT show: no wrong code occurred, so nothing here proves that a real misread is
caught; the limits are placed below the right reads, not above known wrong ones. The name does not
tell apart cards of the same name: the alternate-art or signature twin ("088a" and "088", "310" and
"310*") and two cards of one champion whose second name line was not read. On foil cards part of
the name is often lost ("MARTIALPA"); that is why an unread name does not reject by default.
A colour check of the frame against the domain was not built: 44 % of the look-alike pairs
(2,367 of 5,416, counted both ways) lie in the same domain, so it could not separate them, and it
needs the phone's real colours.

## Full order by set and number

`src/lib/sort/passes.ts`: every card kind gets a place number, written in "digits" of one sort
drawer each; pass 1 sorts by the last digit, and so on. After each pass the piles go back into the
feeder in drawer order, unshuffled. With 9 sort drawers: 81 kinds in 2 passes, 729 in 3, 6,561 in 4.
The whole list (1,577 printings) needs 4 passes for any stack; a collection with at most 729 kinds
needs 3 if the page knows it from a session log.

| Cards (made-up collection) | Kinds | Passes | Card moves | Passes if known |
|---|---|---|---|---|
| 500 | 382 | 4 | 2,000 | 3 |
| 1,000 | 619 | 4 | 4,000 | 3 |
| 3,000 | 1,023 | 4 | 12,000 | 4 |

With drawers of 50 or 100 cards (the page now starts at 40 / 80, so more often) a drawer runs full 16 / 46 / 158 times in these runs and the
page stops for it. The tests play the passes and check the final order (also with piles turned over).
Not known yet: in which order the cards of a real drawer lie; the page has a switch for it.

From pass 2 on a card must not go back on the stack after a pause: the feeder takes from the
bottom, the card would be fed last and end out of place. The page then says under every such pause
"do NOT put the card back on the stack ... lay it aside and sort it in by hand at the end", and
counts these cards at the end of the pass. In pass 1 the order of the stack does not matter.

### What the owner is told between passes (after the planner check)

`scripts/plancheck` played 12 million cards through the planner as an owner who follows the page
word by word. The planner had no fault; the page's words had gaps. They are closed like this:

| Gap | Now |
|---|---|
| No reject drawer, and a card that cannot be sorted (not read, not in the list, outside the chosen sets): "put it back on the stack", for ever | In every mode: "No reject drawer is set and this card cannot be sorted: take it out and LAY IT ASIDE". A card that lies wrong still goes back on the stack in pass 1 (another feed can cure that). |
| The gathering text said "2, 3, … up to drawer 10"; with reject drawer 4 to 9 that reads as if its pile went in too | Every drawer is named in order ("in exactly this order: 2, 3, 4, 6, 7, 8, 9, 10"), and "THE PILE OF REJECT DRAWER 5 STAYS OUT". Shown as numbered steps. |
| Nothing was said about the reject pile between passes | It stays out and is not fed again; its cards are sorted in by hand at the end. Only after pass 1 it may go through pass 1 once more (below). |
| A drawer emptied in mid-pass | At "I emptied drawer N" the page says: keep the pile, it is the EARLIER part and goes UNDER what falls in afterwards. The gathering steps say: join the parts first, earlier at the bottom; with "piles are turned over" turn the joined pile, never each part. The note on the sort page said "the later one on top" only; corrected. |
| A stack above 500 cards | "The BOTTOM part goes in first; the next part goes on top of it when there is room. Never the top part first." |
| Reject drawer or "piles are turned over" changed between passes | Pass 1 with empty drawers stores both. The sort page locks them (with the reason and a button "End the full-order run"); the run page refuses to start pass 2+ if they differ. |

Run again with these words (300 random collections, the whole exhaustive part, 150 collections
per simple mode; output kept out of the repo): the endless loop is gone in all five places, and
the gathering text read literally now gives the right order (both "rejects in place" failures
gone). The four failures that remain are the readings the page now forbids in so many words (top
part of a big stack first; each part-pile turned on its own; the earlier part on top; the reject
pile back on the stack): the check plays an owner who does it anyway, which no text can prevent.
In `check.ts` only the owner model was changed (a card that lies right and cannot be sorted is
laid aside; the new gathering sentence is parsed).

### Fewer cards sorted in by hand

A card rejected in any pass leaves the order and is sorted in by hand. With 5 % of the cards not
read in each pass that is about 18.7 % of a 4-pass collection. Two measures:

**(a) The reject pile once more in pass 1.** In pass 1 the order does not matter yet. After pass 1
the page offers: leave the other drawers as they are, put the reject pile into the feeder, press "I
emptied drawer N" and "More cards of pass 1". What is rejected twice stays out.

**(b) The stack of the pass before as a second witness** (`src/lib/run/sequence.ts`,
`src/lib/reader/expect.ts`). The page booked every card of a pass drawer by drawer in the order
they fell (also over an emptied drawer), so the stack of the next pass is known card by card.
From pass 2 on:

- OFF unless switched on (run page, pass 2+; see "After review 6"). A card the reader is not sure of
  is taken as the expected card if (1) the last 4 cards were read
  with certainty and were exactly the expected ones (after cards taken on the list's word the count
  begins again), (2) the evidence of the looks fits the expected
  card: every character of the code read with certainty (0.9) is the expected card's and at least
  60 % of them were read so, or the name band begins the card's name, or the reader read it and
  only Strict refused it, (3) the same evidence rules out every other card expected within 3
  places, and every look-alike and same-named printing of the expected card wherever the list has them, (4) not more than 2 such cards in a row, (5) the card has no twin ("039" / "039a") in the
  card list. Otherwise nothing changes: reject drawer, as before. The log marks such a card
  (CSV column `taken_on_list`).
- Three cards in a row read with certainty that fit nowhere within 3 places: the run pauses, "THE
  STACK IS NOT IN THE ORDER THE PAGE BUILT", with what to check (pile order, a pile left out or
  turned, the reject pile on the stack) and the advice to start again with pass 1. Resume goes on
  without the check. One stray card is no alarm. Piles gathered in the wrong order are noticed at
  the third card (test).
- No list (pass 1, a pass started twice, a page reload in mid-pass, the pretend camera): no check,
  no word.

How it can go wrong, and what stands against it. A missing or extra card shifts the list by one:
the expected card is then not the true one, and rule (3) refuses whenever the neighbour is not
ruled out; a sure read a few places on puts the list in step again, and the word is withdrawn
until 4 sure reads matched. The owner restacks wrongly but consistently: no 4 matches, so no
word, and the pause after 3 misses. Twins: the reader loses the mark while sure of the rest, and
a pass that took "228*" for "228" writes "228" into the list, which would then confirm it (seen in
the measurement); so rule (5). A wrong booking of the pass before is repeated, not created: the
list cannot be better than the pass it comes from.

Measured, on RENDERED cards (`scripts/sweep/listword.txt`; rendered text is not a photo), 240
cards under blur 2 and 3, motion 2 and 3, cover 1 and 2, glare 3 and blur 1 + jpeg 2 at 8 px/mm:
98 rejected by the run page's rules. For 16 of them (16 %) the evidence singled out the true card
among six cards from elsewhere in the order, for 14 (14 %) among its six neighbours in the order.
By condition: nothing at blur 3 (0 of 30), 3 of 28 at motion 3, 9 of 25 under cover, 3 of 9 under
blur 2 and glare 3. 27 of the 98 were cards with a twin (never taken). A WRONG word, tried 392
times (the list expects the next card in the order while the true card lies there, with the true
card expected close by and not): 0. The name band added nothing of its own (twice it agreed with the
code): when the code is not read the reader mostly does not know which way round the card lies.

What that is worth (`scripts/plancheck/rejects.txt`; the passes, gathering and the list are the
app's own, the reader is a model: 5 % of the cards not read in each pass, 40 collections per size):

| | 200 cards | 1,000 | 3,000 |
|---|---|---|---|
| today | 18.9 % by hand | 18.7 % | 18.6 % |
| (a), half of the reject pile fails again | 16.8 % | 16.3 % | 16.5 % |
| (a), the pile fails no more often than any card | 14.8 % | 14.3 % | 14.7 % |
| (b), evidence fits for 25 % of the unread cards | 16.7 % | 16.4 % | 16.2 % |
| (b), 50 % | 13.9 % | 14.0 % | 13.6 % |
| (a) half + (b) 50 % | 11.8 % | 11.5 % | 11.3 % |
| (a) half + (b) 75 % | 8.8 % | 8.4 % | 8.2 % |

In all these runs: final stack in order, no card in a wrong drawer, no false alarm. Which line
applies to the real machine is NOT known: it depends on why real cards are not read. The rendered
measurement (16 %) sits below the 25 % line; its mix is harsh (a third of its rejects are cards
blurred beyond reading).

Not done, proposals: take the name band when the card's way round is unknown (read both ways);
keep the list over a page reload and over a pass that is stopped and started again; use the list
in pass 1 of a second order run of the same collection; show the next expected cards on the page.
None of (b) was tried with a camera.

## Adding cards by hand

No key and no fetching: new printings are typed into a CSV file and merged.

```sh
node scripts/merge-cards.mjs                    # sets in the list and cards per set
node scripts/merge-cards.mjs new.csv            # checks only
node scripts/merge-cards.mjs new.csv --write    # writes src/lib/data/cards.json
```

Columns and rules are at the top of `scripts/card-merge.mjs`, an example is
`scripts/new-cards.example.csv`. It refuses wrong code shapes, unknown types, rarities and domains,
a card twice in the file, and a card already in the list (`--replace` overwrites).
`npm run cards` rebuilds the list from its two web sources and would drop hand-typed cards those do
not have; merge the CSV again afterwards.

In the list now (1,577 printings): OGN 353, OGS 24, SFD 302, UNL 299, VEN 240, RAD 220, and the
promo groups OPP 117, PR 13, JDG 3, ARC 6. Missing, going by `docs/concept/phone-reader-research.txt`:
the Worlds 2025 promos and other printings with a note in their number ("OGN-263-Worlds",
"RAD-157-Prize"; what is printed on them is not known), about 15 Radiance and 6 Vendetta printings
that only one source lists, and the sets not out yet: Legacy LGC (2027-01-29, 13 previews known) and
The Reckoning REC (2027-04-30).

## Not tested on a phone yet

Everything has only run on a computer: the tests, and headless Chromium with a pretend camera
(which has no WebGPU, so the reader ran on WASM there: about 220 to 410 ms per card from the strip).
Never tried on a real phone: the offline install, the wake lock, the height finder and light test
with a real camera, the stale-picture guard with a real camera, and reading speed. Bluetooth and
USB have never been connected to a board. Nothing was tried on an iPhone.
Also only on a computer so far: whether the phone's browser gives a capture time for camera
pictures (without it every look waits 300 ms longer), the reader's self-test on a real graphics
chip, the time of the name check on the phone (it must fit into the 6 s per card), the stored zoom,
and the certainty limits against real misreads.

## iPhone

Not tried on an iPhone; everything here was looked up (2026-12-24) or tested on a PC. Sources and
what the board must offer: `scripts/iphone/FIRMWARE-NEEDS.txt`.

Safari on an iPhone has no Web Bluetooth and no Web Serial, and every other browser on an iPhone
is Safari inside (also in the EU: no browser with an own engine has shipped). A page loaded with
https cannot open `ws://` or `http://` to the board in Safari, not even to localhost. The ways,
best first:

| | Way | What it costs | State |
|---|---|---|---|
| 1 | Bluetooth through a helper app: the free browser "Bluefy", or a Safari extension that adds Web Bluetooth | Nothing on the board, nothing in the page. A third-party app must be installed and trusted; whether Bluefy keeps the page offline is not confirmed; the Safari extension is new, unrated, and does not work from the home screen icon | `choose.ts` sees it (`navigator.bluetooth` is simply there); to be tried on an iPhone |
| 2 | Wi-Fi, `wss://` straight to the board, which has a certificate for an own domain name | Plain Safari, also from the home screen, nothing passes the internet while sorting. Board: Wi-Fi, a TLS WebSocket server, one radio at a time. Owner: a domain, a certificate renewed about monthly for ever (the board or a server needs internet for that), a router exception for the name | Page side written and tested on the PC (`ws.ts`); firmware not started |
| 3 | Wi-Fi, plain `ws://` | Android Chrome 147+ only (it asks once for "devices on your local network"), and any page loaded with http (the bench). Never an iPhone | Same class as 2 |
| 4 | WebTransport with a self-signed certificate (Safari 26.4+), or a WebRTC data channel | No domain needed, but no known HTTP/3 server for the ESP32; WebRTC needs offer and answer carried by hand at every connect | Not built |
| 5 | A relay server on the internet | Simple and works everywhere, but is not local | Not built, not wanted |

`WsLink` (`ws.ts`) has the same five members as the Bluetooth link and the same lines; the pairing
code is sent by the run as on Bluetooth. Differences: `open()` gives up after 5 s, and once the
board has sent its first empty line (its heartbeat, every 2 s) 7 s of silence count as a lost
connection. `machineAddress()` (`choose.ts`) turns what the owner typed into the address or says
why this browser will not go there; `advice()` gives the words for an iPhone; `LinkAdvice.svelte`
shows both. To wire it into `/run`: one more entry `ws` in the "Machine" list, a text field kept
under `ADDRESS_KEY`, `makeLink(kind, address.url)` in place of the three `new ...Link()`, and
`<LinkAdvice kind={linkKind} address={...} />` under the list.

The camera on an iPhone, as far as reading the code can tell:

- Fixed: the video is forced to play inside the page and muted, and is started again when the
  page comes back from the background (`src/lib/reader/ios.ts`); Safari leaves it paused.
- A page started from the home screen asks for the camera at every start (WebKit bug 215884, still
  open). In Safari itself the answer can be kept per site in Settings.
- "Back camera" on an iPhone with several lenses is the main lens, which cannot focus closer than
  about 15 to 20 cm on the Pro models. The page does not pick a lens yet; `/probe` lists them all.
- The light (`torch`) and zoom exist from iOS 17 on (torch reported working on 17.5); focus and
  exposure settings are not confirmed. The page already asks the camera what it has before using it.
- The largest picture Safari gives is not documented; `/probe` shows it ("Asked for → got").
- The reader runs on one processor thread everywhere (GitHub Pages cannot send the headers that
  threads need). WebGPU exists from iOS 26; the self-test at loading decides whether it is used.
- Safari forgets a site's stored data (the page's files, the drawer book, the pairing code) after
  7 days of using Safari without visiting it. The home screen app is exempt. The run page asks
  for lasting storage; whether Safari grants it is not confirmed.
- Not used anywhere, so no problem: OffscreenCanvas, ImageCapture, createImageBitmap.
- Keeping the screen on works from iOS 16.4; from the home screen only from 18.4.
