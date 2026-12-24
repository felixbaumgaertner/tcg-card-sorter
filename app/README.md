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
- `src/lib/reader/dock.ts`: dock mode: reads only the strips where the code line can be.
- `src/lib/reader/calibrate.ts`, `template.ts`, `plane.ts`: the template and finding it in a picture.
- `src/lib/reader/geometry.ts`: is a card there, crooked, short of the end stop, a second card peeking out.
- `src/lib/link/`: the line to the machine. `link.ts` is the interface and the parser; `mock.ts` a pretend machine; `ble.ts` (Bluetooth) and `serial.ts` (USB) are written but have never talked to a board.
- `src/lib/run/session.ts`: one sorting run; `simulate.ts`: whole runs with faults; `inventory.ts`: what lies in which drawer, CSV.
- `src/lib/sort/passes.ts`: full order in several passes.
- `src/lib/reader/quality.ts`, `frames.ts`, `src/lib/bench.ts`: sharpness, glare, height advice; fresh camera pictures; the results text.
- `src/service-worker.ts`, `src/lib/update.ts`: offline app and its updates.
- `src/lib/data/cards.json`: the card list (text only). `prices.sample.json`: **made-up prices**, see `scripts/build-prices.mjs`.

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

`src/lib/link/mock.ts` is a pretend machine that speaks these lines (card numbers never reused, new
number after resume, timeouts, rule R2 `CHECK` lines, the board's own reject, pairing, lost
connection, `home needed:`, `resume counted`, `drop`). `src/lib/run/simulate.ts` plays whole runs
against it with random faults and checks every card. In a browser: `/run?sim=7&cards=500`, driven
by `e2e/sim-run.cjs` (needs playwright-core and a built site served by `vite preview`; not part of
`npm test`).

## Every way to a wrong drawer, and what stands against it

| # | How it could happen | Guard |
|---|---|---|
| 1 | The code is misread as another real card | Only codes of cards in the list count; a plain number needs its "/total"; two looks in a row must name the same card (`agreeingLook`; can be switched off, the page then warns). Not covered: the same misread twice. Measured so far: 0 wrong in 360 dock reads of the test photos. |
| 2 | The card is not in the list, or not read | Reject drawer; with reject drawer 0 the machine is stopped. Never a sorted drawer (`planCard`, tested). |
| 3 | A slow look ends after the board gave up, and its answer hits the next card | Every `card ready`, pause, stop, resume and lost connection makes older looks void (`turn` in `session.ts`); and `to` carries the card number, which the board checks. Tested with a swapped card. |
| 4 | The card is swapped or moved during a pause | After a pause nothing is sent; `resume` announces the card under a new number and it is looked at afresh. |
| 5 | The camera stalls and shows the previous card | Every look waits for a picture newer than its start (`frames.ts`); none within 1.5 s stops the machine. |
| 6 | The board drops into another slot than asked | `card done` names the slot; a difference stops the run and names both drawers. |
| 7 | The card leaves the platform at an odd time (may have gone next door) | The board's `CHECK drawer` line: shown big with the drawers to look into, kept in the log and the CSV. |
| 8 | Lines lost or overtaken over Bluetooth | Lines are joined at the new-line sign; `card ready` overtaking `card done` is booked right; the board's count (`k of total`) is shown beside the page's. A lost `card ready` only costs a pause. |
| 9 | The card lies crooked, short, or a second card peeks out | Lies-right check before reading (needs the empty platform from the dock set-up; the page warns if it is missing). Crooked: stop, or reject drawer if set so. A double: always stop. |
| 10 | Two cards exactly on top of each other | NOT caught by the phone. Owner's decision for now: accepted. |
| 11 | A drawer is full and the card bounces | A card for a full drawer pauses the machine ("drawer N is full", the card stays on the platform); capacities are set on `/sort`. Tiles turn amber at 90 %. |
| 11a | A drawer is pulled out while the machine runs (there is no drawer sensor; the card is lost or lands elsewhere) | "Pause / take a drawer out" sends `pause`; the page says "Wait" until the board's `Paused on request` line, only then "drawers may come out"; "I emptied drawer N" resets and logs the count; resume only after confirming all drawers are back. A full drawer goes the same way. Not enforceable: the owner pulling a drawer without pausing. |
| 11b | The picture shakes after a servo step (the arm is soft) and a blurred frame is misread | Two looks only agree if the picture did not move between them (`steady`, 48 × 64 grey copies, limit `MOTION_LIMIT` is a guess until measured on the arm). Costs about the shake time per card: 2 looks without shake, 4 with 0.5 s, 6 with 1 s (emulated). |
| 11c | An answer reaches a board that paused meanwhile | The page sends no `to` once it asked for a pause or saw PAUSED; the board refuses one anyway ("... the run is paused") and the page then only shows that. |
| 12 | A number that is no drawer | Only whole numbers 1 to 10 are ever sent (`session.ts`, tested); the board refuses others too. |
| 13 | The sort mode or the pass is changed in mid-run | Both are locked while a run is paused; the tables are read once when the page opens. |
| 14 | Broken tables (ranges the wrong way round, no ranges, value lines not rising) | Start is refused with the reason. |
| 15 | Sorting by value with made-up prices | The built-in price list is a SAMPLE; with a real machine, value mode will not start until a real price file is built. |
| 16 | Pretend camera with the real machine | Asks first, and a red line stays on the page: the drawers are random. |
| 17 | Another board, or another phone | Pairing code; one phone at a time. |
| 18 | Full order: the place numbers change between passes | The whole card list is numbered by default; numbering only the session log's kinds is fixed before pass 1 and locked afterwards. A card outside the numbering is rejected. Piles gathered in the wrong order give a wrong ORDER, not a wrong drawer: the page shows how to gather after each pass. |
| 19 | The phone sleeps or the page goes to the background | Screen wake lock; if it happens anyway the board's timeout pauses and guard 3 applies. |
| 20 | A foil is priced as non-foil | Value mode setting "foil unsure": such a card goes to the reject drawer by default. |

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
