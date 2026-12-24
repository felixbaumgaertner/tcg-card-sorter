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
the tilt; a count taken back; `status` with cards per slot; protocol lines sent before ordinary
ones, ordinary lines lost with the "(Bluetooth: N lines lost ...)" note; a reset. It does not play:
the hub's corner calibration, `hub 0`, restarts that keep the servo angles.

`src/lib/run/simulate.ts` plays whole runs against it with random faults and checks every card
and every count; the connection is cut at random moments of the look, the tilt, the drop and the
next feed. In a browser: `/run?sim=7&cards=500`, driven by `e2e/sim-run.cjs` (needs
playwright-core and a built site served by `vite preview`; not part of `npm test`).

### Counts after a lost connection

The page asks `status` and reads `sorter: ..., N sorted, M rejected, ...` and `cards per slot
since power-on: ...`. That is enough to square the counts, but `status` is an ordinary line and
can be lost on a slow link. Asked of the firmware (the emulator plays both with `hasCount`, the
page already understands them):

- command `count`, answered with a protocol-priority line
  `count: <k> done, last card <n> slot <s>, slots <c1> <c2> <c3> <c4> <c5> <c6> <c7> <c8> <c9> <c10>`
  (`k` = cards counted in this run, slots = this run's cards per slot);
- when a count is taken back, a protocol-priority line `card undone <n> slot <s> | <k> of <total>`
  (or `| <k> so far`) before the PAUSED line.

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
| 8 | Lines lost or overtaken over Bluetooth, or the connection drops while a card falls | Lines are joined at the new-line sign; `card ready` overtaking `card done` is booked right. The board's count is followed, never the page's guess: every `card done` and every `PAUSED` line carries it, and `status` is asked before a start and after a lost connection (cards per slot). A card whose `card done` was lost is then booked where it was sent; a difference that cannot be squared is shown in red with the drawers. A count the board takes back ("is NOT counted any more") is taken back in the list and the log. |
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
| 24 | The board is switched off and on (servos limp) | `home` alone moves nothing then: the board asks for levelling by hand, the page shows that step and sends `home level` only on the owner's word. |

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
