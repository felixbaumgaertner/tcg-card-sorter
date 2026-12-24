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
- `src/lib/link/ws.ts`, `choose.ts`, `LinkAdvice.svelte`: the Wi-Fi line (WebSocket) and the words for the connect screen, see "iPhone" below. Not wired into `/run` yet.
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

### The browser check (`scripts/e2e/run-e2e.cjs`)

Walks through the BUILT pages in headless Chromium at 412 x 915: every page (console errors, width), runs in
every sort mode, a full order through all passes, pause / drawers out / stop / forget, every fault of the
pretend machine one at a time (also both kinds of restart), drawer full, a reload in mid-run and at a "did not
leave" pause, camera mode with Chromium's fake camera, offline reload, three simulated runs of 60 cards.
After every step it adds up: page drawers + red list against the cards that physically lie in the pretend
machine's drawers. It also fails when console wording reaches the screen.

    BASE_PATH=/tcg-card-sorter npm run build
    npm run e2e                 # all; exit code 1 on a defect
    ONLY=faults npm run e2e     # one part: pages, modes, passes, pause, faults, full, again, reload, settings, offline, sim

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
emptied drawer N" and "Start again". What is rejected twice stays out.

**(b) The stack of the pass before as a second witness** (`src/lib/run/sequence.ts`,
`src/lib/reader/expect.ts`). The page booked every card of a pass drawer by drawer in the order
they fell (also over an emptied drawer), so the stack of the next pass is known card by card.
From pass 2 on:

- A card the reader is not sure of is taken as the expected card if (1) the last 4 cards were read
  with certainty and were exactly the expected ones, (2) the evidence of the looks fits the expected
  card: every character of the code read with certainty (0.9) is the expected card's and at least
  60 % of them were read so, or the name band begins the card's name, or the reader read it and
  only Strict refused it, (3) the same evidence rules out every other card expected within 3
  places, (4) not more than 2 such cards in a row, (5) the card has no twin ("039" / "039a") in the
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
