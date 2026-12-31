// End-to-end walk through the BUILT run page (and the other pages) in headless Chromium.
//
// How to run (from app/):
//   BASE_PATH=/tcg-card-sorter npm run build
//   node scripts/e2e/run-e2e.cjs            (or: npm run e2e)
// The script copies app/build to a temporary folder and serves the copy itself, so a later
// rebuild does not disturb a run. Exit code 1 when a defect was found.
//
// Playwright is NOT a dependency of the app and must stay outside it. Install it anywhere else:
//   npm install --prefix ~/.cache/e2e-playwright playwright-core
//   npx --prefix ~/.cache/e2e-playwright playwright-core install chromium-headless-shell
// and name the place if it is not one of the defaults below:
//   PW=<folder>/node_modules/playwright-core   CHROME=<path to chrome-headless-shell>
// Other switches: ONLY=pages,connect,modes,passes,pause,faults,full,again,reload,settings,offline,sim (or a
// fault's name); E2E_OUT=<folder for results.txt, shots/, faults-machine-lines.txt> (default: this
// folder); BASE=<address of a site that is served already> (then nothing is copied or served).
//
// The pretend machine of the page is reached by rewriting the page's own chunk on the way in
// (exposes the MockMachine and SortRun objects, makes feed/cycle faster); nothing on disk changes.
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const PW_PLACES = [process.env.PW, path.join(os.homedir(), '.cache/e2e-playwright/node_modules/playwright-core'), '/tmp/claude-1000/s/137634764451/scratchpad/pw/node_modules/playwright-core'].filter(Boolean);
const PW = PW_PLACES.find((p) => fs.existsSync(path.join(p, 'package.json')));
if (!PW) {
	console.error(`playwright-core was not found in:\n  ${PW_PLACES.join('\n  ')}\nInstall it OUTSIDE the app (see the head of this file) and name it with PW=...`);
	process.exit(2);
}
const { chromium } = require(PW);
const SHELLS = path.join(os.homedir(), '.cache/ms-playwright');
const CHROME =
	process.env.CHROME ||
	(fs.existsSync(SHELLS)
		? fs
				.readdirSync(SHELLS)
				.filter((d) => d.startsWith('chromium_headless_shell-'))
				.sort()
				.map((d) => path.join(SHELLS, d, 'chrome-headless-shell-linux64/chrome-headless-shell'))
				.filter((f) => fs.existsSync(f))
				.at(-1)
		: undefined);
const BUILD = path.join(__dirname, '../../build');
const BASE_PATH = '/tcg-card-sorter';
let BASE = process.env.BASE || '';
let served = null;
const OUT = process.env.E2E_OUT || __dirname;
const SHOTS = path.join(OUT, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

/** Serves a COPY of app/build under /tcg-card-sorter on a free port of this computer. */
async function serveCopy() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-build-'));
	fs.cpSync(BUILD, dir, { recursive: true });
	const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8' };
	const server = http.createServer((req, res) => {
		let url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		if (!url.startsWith(BASE_PATH)) return void res.writeHead(404).end('not here');
		url = url.slice(BASE_PATH.length) || '/';
		const tries = url.endsWith('/') ? [url + 'index.html'] : [url, url + '.html', url + '/index.html'];
		for (const t of tries) {
			const file = path.join(dir, path.normalize(t));
			if (!file.startsWith(dir)) break;
			if (fs.existsSync(file) && fs.statSync(file).isFile()) {
				res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
				return void fs.createReadStream(file).pipe(res);
			}
		}
		res.writeHead(404).end('not found');
	});
	await new Promise((done) => server.listen(0, '127.0.0.1', done));
	served = { server, dir };
	return `http://localhost:${server.address().port}${BASE_PATH}`;
}
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;

const out = [];
const defects = [];
const seenDefect = new Set();
function log(...a) {
	const s = a.join(' ');
	out.push(s);
	console.log(s);
}
function defect(title, steps) {
	if (seenDefect.has(title)) return;
	seenDefect.add(title);
	defects.push({ title, steps });
	log('  DEFECT:', title, '|', steps);
}
function flush() {
	const text = [...out, '', '==== DEFECTS ====', ...defects.map((d, i) => `${i + 1}. ${d.title}\n   steps: ${d.steps}`)].join('\n');
	fs.writeFileSync(path.join(OUT, 'results.txt'), text + '\n');
}
const COUNT_IT = 'It lies in its drawer now (it fell, or I put it there): count it';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the page's chunk, opened up --------------------------------------------------------------
async function patchRoutes(ctx) {
	await ctx.route(/\/_app\/immutable\/.*\.js$/, async (route) => {
		const resp = await route.fetch();
		let body = await resp.text();
		if (body.includes('name=`Pretend machine`;')) {
			const before = body;
			body = body.replace('name=`Pretend machine`;', 'name=((globalThis.__mocks??=[]).push(this),`Pretend machine`);');
			body = body.replace('state=`idle`;entries=[];message=``;linkLost=!1;', '__reg=((globalThis.__runs??=[]).push(this),0);state=`idle`;entries=[];message=``;linkLost=!1;');
			body = body.replace(/\{feedMs:700,cycleMs:1200,askToMs:1e4/, '{feedMs:250,cycleMs:450,askToMs:1e4');
			if ((body.match(/__mocks|__runs|feedMs:250/g) || []).length < 3 || before === body) throw new Error('chunk patch did not apply');
		}
		await route.fulfill({ response: resp, body });
	});
}

let browser;
async function newCtx({ patch = true, block = true, storage = null, ua = undefined, init = null } = {}) {
	// E2E_DARK=1: the same run with the phone's dark theme (for the design pictures).
	const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: block ? 'block' : 'allow', userAgent: ua, colorScheme: process.env.E2E_DARK ? 'dark' : 'light' });
	if (init) await ctx.addInitScript(init);
	if (patch) await patchRoutes(ctx);
	if (storage)
		await ctx.addInitScript((s) => {
			try {
				if (location.protocol.startsWith('http') && !sessionStorage.getItem('__init')) {
					for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
					sessionStorage.setItem('__init', '1');
				}
			} catch {}
		}, storage);
	const page = await ctx.newPage();
	page.errors = [];
	page.dialogs = [];
	page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
	page.on('console', (m) => m.type() === 'error' && page.errors.push('console: ' + m.text()));
	page.on('dialog', async (d) => {
		page.dialogs.push(d.message());
		// (the question whether the drawers are empty is asked on the page now: see answerEmpty)
		if (/^Are ALL drawers empty/.test(d.message())) defect('The drawers question is still a browser dialog (OK / Cancel)', d.message());
		d.accept().catch(() => {});
	});
	return { ctx, page };
}

let shotNo = 0;
async function shot(page, name) {
	const file = `${String(++shotNo).padStart(2, '0')}-${name}.png`;
	await page.screenshot({ path: path.join(SHOTS, file), fullPage: true }).catch((e) => log('  shot failed', e.message));
	const over = await page
		.evaluate(() => {
			const w = document.documentElement.clientWidth;
			const bad = [];
			if (document.documentElement.scrollWidth > w) bad.push(`page is ${document.documentElement.scrollWidth}px wide`);
			for (const el of document.querySelectorAll('body *')) {
				const r = el.getBoundingClientRect();
				if (!r.width || r.right <= w + 1) continue;
				let p = el.parentElement,
					clipped = false;
				while (p && p !== document.body) {
					const o = getComputedStyle(p).overflowX;
					if (o === 'auto' || o === 'scroll' || o === 'hidden') {
						clipped = true;
						break;
					}
					p = p.parentElement;
				}
				if (clipped) continue;
				// only the outermost offender
				if (el.parentElement && el.parentElement.getBoundingClientRect().right > w + 1) continue;
				bad.push(`${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''} right=${Math.round(r.right)} "${(el.textContent || '').trim().slice(0, 50)}"`);
			}
			return bad.slice(0, 6);
		})
		.catch(() => []);
	if (page.errors.length) {
		log(`  console errors at ${file}: ${page.errors.join(' || ')}`);
		defect(`Console error on ${new URL(page.url()).pathname}: ${page.errors[0].slice(0, 160)}`, `see shot ${file}`);
		page.errors.length = 0;
	}
	// Console wording must not reach the owner: commands in quotes, "slot", and (in pass 2+) "back on the stack" next to "lay it aside".
	const words = await page
		.evaluate(() => [document.querySelector('section.status')?.innerText ?? '', ...[...document.querySelectorAll('main > p.note')].map((p) => p.innerText).filter((x) => /^The machine says/.test(x)), ...[...document.querySelectorAll('div.bad')].map((d) => d.innerText)].join('\n'))
		.catch(() => '');
	const jargon = words.match(/'resume counted'|'resume'|'to <slot>'|'to \d+ \d+'|'emptied \d+'|'drop'|\bslots? \d|\bslot\b/);
	if (jargon) defect(`The machine's console wording is shown to the owner: ${jargon[0]}`, `shot ${file}: ${words.replace(/\s+/g, ' ').slice(Math.max(0, words.indexOf(jargon[0]) - 120), words.indexOf(jargon[0]) + 80)}`);
	if (/lay it ASIDE/.test(words) && /back on the stack/.test(words.replace(/^PASS \d+ OF A FULL ORDER.*$/gm, '').replace(/\(?not back on the stack[^)]*\)?/g, ''))) defect('Pass 2+: "lay it ASIDE" and "back on the stack" on the same screen', `shot ${file}: ${words.replace(/\s+/g, ' ').slice(0, 400)}`);
	if (over.length) {
		log(`  OVERFLOW at ${file}: ${over.join(' ; ')}`);
		defect(`Overflow beyond 412 px on ${new URL(page.url()).pathname}: ${over[0]}`, `screen of shot ${file}`);
	}
	return file;
}

const status = (page) => page.evaluate(() => document.querySelector('section.status')?.innerText.replace(/\n+/g, ' | ') ?? '(no status box)');
const st = (page) => page.evaluate(() => globalThis.__runs?.at(-1)?.state ?? null);
async function waitFn(page, fn, arg, timeout = 20000) {
	try {
		await page.waitForFunction(fn, arg, { timeout, polling: 50 });
		return true;
	} catch {
		return false;
	}
}
const btn = (page, name, exact = true) => page.getByRole('button', { name, exact });
/** The first button at "left at an unusual time": the card lies where the machine counted it. */
const LIES = /^It lies in drawer \d+: resume$/;
// (firmware review 4: a card that left at an unusual time is not counted before its pause; the neighbour drawers' buttons)
const UNSURE_COUNTS = /^These counts are right: tell the machine/;
const LIES_NEXT = /^It lies in drawer \d+: count it there$/;
async function click(page, name, exact = true) {
	if (/^Start/.test(name)) page.drawersEmpty = await page.evaluate(() => globalThis.__mocks?.at(-1)?.drawers.every((x) => x.length === 0) ?? true).catch(() => true);
	const b = btn(page, name, exact);
	await b.first().click({ timeout: 5000 });
	if (/^(Start|More cards)/.test(name)) await answerEmpty(page);
}
/** The page's own question "Are the drawers empty?" (two named buttons): answered truthfully from the pretend machine's drawers. */
async function answerEmpty(page) {
	await sleep(120);
	const keep = btn(page, 'Cards still lie in the drawers: keep the counts');
	if (!(await keep.isVisible().catch(() => false))) return;
	const empty = page.drawersEmpty !== false;
	log(`  (question "Are the drawers empty?" answered "${empty ? 'All drawers are empty: set the counts to 0' : 'Cards still lie in the drawers: keep the counts'}")`);
	page.dialogs.push('Are the drawers empty? (on the page)');
	await (empty ? btn(page, 'All drawers are empty: set the counts to 0') : keep).click({ timeout: 5000 });
}
async function visible(page, name, exact = true) {
	return btn(page, name, exact).first().isVisible().catch(() => false);
}
const inject = (page, faults) => page.evaluate((f) => Object.assign(globalThis.__mocks.at(-1).options.faults, f), faults);
const mockDo = (page, what) => page.evaluate((w) => globalThis.__mocks.at(-1)[w](), what);

/** Everything that must add up: page drawers + red list against the pretend machine's physical drawers. */
async function totals(page, label) {
	// only when no card is in flight
	await waitFn(page, () => {
		const m = globalThis.__mocks.at(-1);
		return m.gone === null && m.state !== 'MOVE';
	}, null, 4000);
	await sleep(200);
	const t = await page.evaluate(() => {
		const m = globalThis.__mocks.at(-1);
		const r = globalThis.__runs.at(-1);
		const tiles = [...document.querySelectorAll('.tile .count')].map((e) => parseInt(e.textContent, 10));
		const red = [...document.querySelectorAll('div.bad')].filter((d) => /Look into drawer \d+ by hand/.test(d.textContent)).map((d) => Number(d.textContent.match(/Look into drawer (\d+) by hand/)[1]));
		const phys = m.drawers.slice(1).map((d) => d.length);
		const emptied = m.__emptied ?? 0;
		const left = m.options.stack - m.stack.length - (m.platform !== null ? 1 : 0) - (m.__aside ?? 0);
		const logRows = Number(document.body.innerText.match(/Save as CSV \((\d+) rows\)/)?.[1] ?? -1);
		const notes = [...document.querySelectorAll('main > p.note')].map((p) => p.innerText).find((x) => /cards in the drawers/.test(x)) ?? '';
		// A red entry whose card still lies on the platform has not left the stack's side of the sum.
		const redOnPlatform = m.platform !== null && r.doubts.some((e) => e.card === m.cardNumber) ? 1 : 0;
		return { tiles, red, redOnPlatform, phys, emptied, left, logRows, notes, state: r?.state, boardCount: r?.boardCount, summary: r?.summary() };
	});
	const sumTiles = t.tiles.reduce((a, b) => a + b, 0);
	const physSum = t.phys.reduce((a, b) => a + b, 0);
	const ok = sumTiles + t.red.length - t.redOnPlatform === t.left - t.emptied;
	log(`  totals[${label}]: drawers=${t.tiles.join(',')} (${sumTiles}) red=${t.red.length}${t.red.length ? '(' + t.red.join(',') + ')' : ''} left-the-stack=${t.left} emptied=${t.emptied} physical=${t.phys.join(',')} (${physSum}) log=${t.logRows} board=${t.boardCount} ${ok ? 'OK' : 'MISMATCH'}`);
	log(`    note: ${t.notes.replace(/\s+/g, ' ')}`);
	if (!ok) defect(`Totals do not add up after ${label}: drawers ${sumTiles} + red ${t.red.length} != ${t.left - t.emptied} cards that left the stack`, `scenario "${label}"; physical drawers ${t.phys.join(',')}, page ${t.tiles.join(',')}`);
	for (let d = 0; d < 10; d++) {
		const redIn = t.red.filter((x) => x === d + 1).length;
		if (t.tiles[d] > t.phys[d]) defect(`Drawer ${d + 1} shows more cards than physically in it (${label})`, `page ${t.tiles[d]}, machine ${t.phys[d]}`);
		if (t.tiles[d] + redIn < t.phys[d] - 0) {
			// a card physically in a drawer that the page neither counts nor names in red
			defect(`A card lies in drawer ${d + 1} that is neither counted nor in the red list (${label})`, `page ${t.tiles[d]} + red ${redIn}, machine ${t.phys[d]}`);
		}
	}
	if (t.logRows >= 0 && t.logRows !== sumTiles + t.emptied) log(`    (session log ${t.logRows} rows, drawers ${sumTiles}, emptied ${t.emptied})`);
	return t;
}

/** The owner empties drawer d by hand (page button) and physically. */
async function emptyDrawerPhys(page, d) {
	await page.evaluate((d) => {
		const m = globalThis.__mocks.at(-1);
		m.__emptied = (m.__emptied ?? 0) + m.drawers[d].length;
		m.drawers[d] = [];
	}, d);
}

async function homeSteps(page) {
	for (let i = 0; i < 20; i++) {
		if (await visible(page, 'Platform is empty: set level')) await click(page, 'Platform is empty: set level');
		else if (await visible(page, 'Both are level, platform is empty')) await click(page, 'Both are level, platform is empty');
		else if ((await visible(page, 'Start')) || (await visible(page, 'Start again'))) return;
		await sleep(250);
	}
}
async function connectPlain(page, { count = 8, mode = null, unread = 0, path: p = '/run' } = {}) {
	await page.goto(BASE + p);
	await page.locator('label:has-text("Machine") select').selectOption('mock');
	await page.locator('label:has-text("Eyes") select').selectOption('pretend');
	await click(page, 'Connect');
	await btn(page, 'Platform is empty: set level').waitFor({ timeout: 8000 });
	await click(page, 'Platform is empty: set level');
	await sleep(300);
	if (await visible(page, 'Both are level, platform is empty')) await click(page, 'Both are level, platform is empty');
	await btn(page, 'Start').waitFor({ timeout: 8000 });
	if (mode) await page.locator('label:has-text("Sort by") select').selectOption(mode);
	await page.locator('label:has-text("Cards (0") input').fill(String(count));
	await page.locator('label:has-text("Pretend unread") input').fill(String(unread));
}

async function waitPaused(page, timeout = 15000) {
	return waitFn(page, () => globalThis.__runs.at(-1)?.state === 'paused' && !globalThis.__runs.at(-1).pausing, null, timeout);
}
async function waitDropped(page, n, timeout = 20000) {
	return waitFn(page, (n) => globalThis.__mocks.at(-1).dropped.length >= n, n, timeout);
}
const dropped = (page) => page.evaluate(() => globalThis.__mocks.at(-1).dropped.length);

/** After a pause handled: the run must go on (next card dropped). */
async function goesOn(page, label) {
	const n = await dropped(page);
	const ok = await waitDropped(page, n + 1, 12000);
	if (!ok) {
		const s = await status(page);
		await shot(page, `stuck-after-${label}`);
		defect(`Run does not go on after "${label}"`, `status: ${s.slice(0, 200)}`);
	}
	return ok;
}

// --- scenarios ----------------------------------------------------------------------------------

async function scenarioModes() {
	for (const mode of ['domain', 'rarity', 'value', 'setnum']) {
		log(`\n## Run of 8 cards, sort by ${mode} (pretend machine, pretend camera, 10 % unread)`);
		const { ctx, page } = await newCtx();
		await connectPlain(page, { count: 8, mode, unread: 10 });
		await shot(page, `${mode}-ready`);
		if (await btn(page, 'Start').isDisabled()) {
			log(`  Start is disabled: ${await status(page)}`);
			await ctx.close();
			continue;
		}
		await click(page, 'Start');
		await waitFn(page, () => ['looking', 'moving'].includes(globalThis.__runs.at(-1)?.state), null, 8000);
		await shot(page, `${mode}-running`);
		const fin = await waitFn(page, () => globalThis.__runs.at(-1)?.state === 'finished' || globalThis.__runs.at(-1)?.state === 'paused', null, 60000);
		const s = await status(page);
		log(`  status: ${s}`);
		if (!fin || (await st(page)) !== 'finished') defect(`Run by ${mode} did not finish`, s);
		await page.locator('.tile').nth(0).click();
		await shot(page, `${mode}-finished`);
		const t = await totals(page, `run by ${mode}`);
		const over = s.match(/The run is over: (\d+) cards? went into drawers, (\d+) of them into the reject drawer/);
		if (/Run finished: \d+ sorted, \d+ rejected/.test(s)) defect('Finished screen shows the machine\'s own "Run finished: n sorted, m rejected" (its "rejected" is not the page\'s)', s.slice(0, 200));
		if (!over) defect('Finished screen lacks the line "The run is over: n cards went into drawers, m of them into the reject drawer"', s.slice(0, 200));
		else if (t.summary && (Number(over[2]) !== t.summary.rejected || Number(over[1]) !== t.summary.sorted + t.summary.rejected)) defect('Finished screen: the big line and the figures under the drawers disagree', `run of 8 by ${mode}: "${over[0]}" against sorted ${t.summary.sorted}, rejected ${t.summary.rejected}`);
		const cells = await page.locator('table tbody td:nth-child(2)').allInnerTexts();
		const glued = cells.find((c) => /\Scheck$/.test(c));
		if (glued) defect('Session log: the word "check" is glued to the card name', `e.g. "${glued}"`);
		if (t.tiles.reduce((a, b) => a + b, 0) !== 8) defect(`Run by ${mode} of 8 cards booked ${t.tiles.reduce((a, b) => a + b, 0)}`, '');
		if (mode === 'value' && !(await page.getByText('Prices:').isVisible())) defect('Value mode shows no price note', '');
		if (mode === 'setnum') {
			// the full order can be numbered from the session log
			const b = btn(page, 'Number only the cards of the session log (before pass 1)');
			const before = await page.locator('p.note', { hasText: 'Full order:' }).innerText().catch(() => '');
			if (await b.isVisible()) {
				await b.click();
				const after = await page.locator('p.note', { hasText: 'Full order:' }).innerText().catch(() => '');
				log(`  full order before: ${before}\n  after numbering the log: ${after}`);
				await shot(page, 'setnum-numbered-from-log');
				await click(page, 'Number the whole list again');
			} else defect('"Number only the cards of the session log" button not shown in setnum mode', '');
		}
		await ctx.close();
	}
}

async function scenarioPasses() {
	log('\n## Full order by set and number: every pass to the end (6 cards a pass), a jam in pass 2');
	const { ctx, page } = await newCtx();
	await connectPlain(page, { count: 6, mode: 'setnum' });
	// The page keeps the pass number: the list only says "by the tables" or "in passes".
	const passSel = page.locator('label').filter({ hasText: /^\s*Set and number/ }).locator('select');
	const offered = await passSel.locator('option').allInnerTexts();
	const n = Number((offered.join(' ').match(/full order in (\d+) passes/) || [])[1] || 0);
	log(`  passes offered: ${n} (${offered.join(' | ')})`);
	if (offered.length !== 2) defect('The pass can still be picked from a list', offered.join(' | '));
	await passSel.selectOption('passes');
	for (let p = 1; p <= n; p++) {
		const note = await page.locator('p.note', { hasText: 'Full order:' }).innerText();
		log(`  pass ${p} note: ${note.replace(/\s+/g, ' ')}`);
		const startName = `Start pass ${p} of ${n}`;
		if (!(await visible(page, startName))) defect(`Pass ${p}: the one button for the next pass ("${startName}") is not offered`, await status(page));
		if (p > 1 && !(await visible(page, `More cards of pass ${p - 1}`))) defect(`After pass ${p - 1}: "More cards of pass ${p - 1}" is not offered`, await status(page));
		if ((await visible(page, 'Start again')) || (await visible(page, 'Start'))) defect(`Pass ${p}: a plain "Start" / "Start again" stands beside the pass button`, await status(page));
		await click(page, startName);
		if (p === 2) {
			await waitDropped(page, (await dropped(page)) + 2);
			await inject(page, { notFlat: 1 });
			await waitPaused(page);
			await inject(page, { notFlat: 0 });
			const s = await status(page);
			log(`  pass 2 pause: ${s}`);
			await shot(page, 'pass2-pause-lay-aside');
			if (!/ASIDE/.test(s)) defect('Pass 2 pause does not say to lay the card aside', s);
			// lay it aside (not back on the stack)
			await page.evaluate(() => {
				const m = globalThis.__mocks.at(-1);
				m.platform = null;
				m.__aside = (m.__aside ?? 0) + 1;
			});
			await click(page, 'Resume');
		}
		const ok = await waitFn(page, () => globalThis.__runs.at(-1)?.state === 'finished', null, 60000);
		const s = await status(page);
		log(`  pass ${p} end: ${s}`);
		if (!ok) defect(`Pass ${p} did not finish`, s);
		if (p === 2 && !/laid aside/.test(s)) defect('End of pass 2 does not name the card laid aside', s);
		await shot(page, `pass${p}-finished`);
		await totals(page, `pass ${p}`);
		// gather: the page's drawers are emptied; the cards physically back on the stack
		await click(page, 'All drawers emptied');
		await page.evaluate(() => {
			const m = globalThis.__mocks.at(-1);
			for (let d = 1; d <= 10; d++) {
				m.stack.unshift(...m.drawers[d]);
				m.drawers[d] = [];
			}
		});
		const tilesAfter = await page.locator('.tile .count').allTextContents();
		if (tilesAfter.some((x) => parseInt(x, 10) !== 0)) defect('"All drawers emptied" leaves counts on the tiles', tilesAfter.join(' '));
		if (p === 1) {
			// One mis-tap must not lose the counts: Undo brings them back, on the page and on the board.
			if (!(await visible(page, 'Undo'))) defect('"All drawers emptied" offers no Undo', await status(page));
			else {
				await click(page, 'Undo');
				await sleep(300);
				const back = await page.locator('.tile .count').allTextContents();
				const board = await page.evaluate(() => globalThis.__mocks.at(-1).fill.slice(1).reduce((a, b) => a + b, 0));
				log(`  after Undo: tiles ${back.map((x) => parseInt(x, 10)).join(',')}; board counts ${board} cards`);
				if (back.reduce((a, x) => a + parseInt(x, 10), 0) === 0) defect('Undo after "All drawers emptied" does not bring the counts back', back.join(' '));
				if (board === 0) defect('Undo after "All drawers emptied" does not give the board its counts back', String(board));
				await shot(page, 'pass1-after-undo');
				await click(page, 'All drawers emptied');
				await shot(page, 'pass1-emptied-undo-offered');
			}
		}
	}
	if (!/last pass/.test(await page.locator('section.status').innerText())) defect('After the last pass the page does not say that the order is complete', await status(page));
	if (await visible(page, `Start pass ${n + 1} of ${n}`)) defect('A pass beyond the last one is offered', await status(page));
	await shot(page, 'passes-complete');
	await ctx.close();
}

async function scenarioPause() {
	log('\n## Pause / take a drawer out, empty a drawer, resume; Stop; Forget this run');
	const { ctx, page } = await newCtx();
	await connectPlain(page, { count: 0 });
	await click(page, 'Start');
	await waitDropped(page, 4);
	await click(page, 'Pause / take a drawer out');
	await sleep(60);
	log(`  just after Pause: ${await status(page)}`);
	await shot(page, 'pause-wait');
	await waitPaused(page);
	const s = await status(page);
	log(`  paused: ${s}`);
	await shot(page, 'pause-drawers-may-come-out');
	if (!/drawers may come out/.test(s)) defect('Pause on request does not say drawers may come out', s);
	const empt = page.getByRole('button', { name: /^I emptied drawer \d+/ });
	const k = await empt.count();
	if (k) {
		const label = await empt.first().innerText();
		const d = Number(label.match(/drawer (\d+)/)[1]);
		await empt.first().click();
		await emptyDrawerPhys(page, d);
		log(`  clicked "${label}"`);
		const after = await page.locator('.tile .count').nth(d - 1).innerText();
		if (parseInt(after, 10) !== 0) defect(`"I emptied drawer ${d}" did not zero its tile`, after);
	} else defect('No "I emptied drawer N" buttons at a pause on request', s);
	await click(page, 'All drawers are in: resume');
	log(`  dialogs: ${page.dialogs.join(' / ')}`);
	await goesOn(page, 'All drawers are in: resume');
	await totals(page, 'pause and resume');
	// Stop
	await click(page, 'Stop');
	await waitPaused(page);
	const s2 = await status(page);
	log(`  after Stop: ${s2}`);
	await shot(page, 'after-stop');
	await totals(page, 'stop');
	// a card may lie on the platform; the owner takes it off
	await mockDo(page, 'takeCardOff');
	await click(page, 'Forget this run');
	await sleep(400);
	const s3 = await status(page);
	log(`  after Forget this run: ${s3}`);
	await shot(page, 'after-forget');
	await totals(page, 'forget after stop');
	await ctx.close();
}

/** One fault of the pretend machine: inject, see the screen, do what it says, check it goes on. */
async function oneFault(page, f) {
	log(`\n### fault: ${f.name}`);
	await waitFn(page, () => ['feeding', 'looking', 'moving'].includes(globalThis.__runs.at(-1)?.state), null, 8000);
	if (f.at) await waitFn(page, f.at, null, 10000);
	if (f.faults) await inject(page, f.faults);
	if (f.act) await f.act(page);
	const paused = f.noPause ? true : await waitPaused(page, 15000);
	if (f.faults) await inject(page, Object.fromEntries(Object.keys(f.faults).map((k) => [k, 0])));
	await sleep(250);
	const s = await status(page);
	log(`  screen: ${s}`);
	const red = await page.locator('div.bad').allInnerTexts();
	if (red.length) log(`  red: ${red.map((x) => x.replace(/\s+/g, ' ')).join(' || ')}`);
	await shot(page, `fault-${f.name}`);
	if (!paused) defect(`Fault "${f.name}" did not pause the run`, s);
	if (f.expect && !f.expect.test(s + ' ' + red.join(' '))) defect(`Fault "${f.name}": screen lacks ${f.expect}`, s.slice(0, 300));
	if (f.refuse && f.refuse.test(s)) defect(`Fault "${f.name}": screen says ${f.refuse}`, s.slice(0, 300));
	if (f.then) await f.then(page, s);
	await sleep(300);
	if (!f.ends) await goesOn(page, f.name);
	await totals(page, `fault ${f.name}`);
}

async function scenarioFaults() {
	log('\n## Every fault of the pretend machine, one at a time (run "until stopped")');
	const { ctx, page } = await newCtx();
	await connectPlain(page, { count: 0 });
	await click(page, 'Start');
	await waitDropped(page, 2);
	const TOOK = 'I took the card off the platform: resume';
	const NONE = 'No card lay on the platform: resume';
	const takeOffResume = async (page) => {
		await mockDo(page, 'takeCardOff');
		// A card that was sent and that no sensor sees: the page asks which it was (two buttons).
		await click(page, (await visible(page, TOOK)) ? TOOK : 'Resume');
	};
	/** Review 6, finding 1: the card fell early during the tilt. The owner says "no card lay there", looks, and says what was found. */
	const fellEarly = async (page, s) => {
		if (!(await visible(page, NONE))) return defect('Card fell early during the tilt: the page does not ask whether a card lay on the platform', s.slice(0, 300));
		await click(page, NONE);
		await sleep(500);
		const s2 = await status(page);
		log(`  after "${NONE}": ${s2.slice(0, 260)}`);
		const red = await page.locator('div.bad').allInnerTexts();
		if (!red.some((x) => /Look into drawer \d+ by hand/.test(x))) defect('Card fell early during the tilt: after Resume it is in no list (no red entry)', s2.slice(0, 300));
		await shot(page, 'fault-fell-early-red-list');
		// The board asks once more ("... is not seen"): one more press.
		if (await waitPaused(page, 3000)) await click(page, (await visible(page, NONE)) ? NONE : 'Resume');
		const f = await page.evaluate(() => globalThis.__mocks.at(-1).fellEarly.at(-1));
		log(`  the card fell into drawer ${f.slot} (sent to ${f.sent})`);
		if (f.slot === f.sent) await page.getByRole('button', { name: new RegExp(`^It lies in drawer ${f.sent}: count it`) }).first().click();
		else {
			// It lies in a flatter drawer: the owner takes it out and puts it back on the stack.
			await page.evaluate((f) => {
				const m = globalThis.__mocks.at(-1);
				m.drawers[f.slot].splice(m.drawers[f.slot].lastIndexOf(f.physical), 1);
				m.stack.push(f.physical);
			}, f);
			await page.getByRole('button', { name: 'It is not there' }).first().click();
		}
	};
	const faults = [
		{ name: 'not-flat', faults: { notFlat: 1 }, expect: /Take the card/, then: takeOffResume },
		{ name: 'jam-no-card', faults: { jam: 1 }, expect: /No card arrived/, refuse: /Take the card out/, then: takeOffResume },
		{ name: 'moved-while-waiting', faults: { movedAsk: 1 }, then: takeOffResume },
		{ name: 'moved-during-tilt', faults: { movedTilt: 1 }, expect: /moved before the gate opened/, then: takeOffResume },
		{ name: 'moved-during-tilt-card-fell-early', faults: { movedTilt: 1, movedFell: 1 }, expect: /may have FALLEN during the tilt/, then: fellEarly },
		{ name: 'still-seen-after-drop', faults: { stillSeen: 1 }, then: takeOffResume },
		{
			name: 'did-not-leave-took-off',
			faults: { stuck: 1 },
			expect: /did not leave/,
			then: async (page) => {
				if (await visible(page, 'Resume')) defect('Plain "Resume" offered at "did not leave"', '');
				await mockDo(page, 'takeCardOff');
				await click(page, 'I took the card off the platform: resume');
				await sleep(800);
				const again = await status(page);
				if (/gone from the platform/.test(again)) {
					log(`  after "I took the card off": ${again}`);
					await shot(page, 'fault-did-not-leave-asked-again');
					defect('"I took the card off the platform: resume" does not resume: the same screen comes back and the owner must say it a second time', `pause "did not leave", take the card off, press the button: the board answers "The card is gone from the platform. If you took it out: 'resume' again..." under the unchanged headline "Take the card out" with the same two buttons`);
					await click(page, 'I took the card off the platform: resume');
				}
			}
		},
		{
			name: 'did-not-leave-fell-count-it',
			faults: { stuck: 1 },
			then: async (page) => {
				const before = await page.evaluate(() => globalThis.__mocks.at(-1).target);
				const tile0 = parseInt(await page.locator('.tile .count').nth(before - 1).innerText(), 10);
				await mockDo(page, 'fellIn');
				await click(page, COUNT_IT);
				await sleep(800);
				const tile1 = parseInt(await page.locator('.tile .count').nth(before - 1).innerText(), 10);
				log(`  drawer ${before}: ${tile0} -> ${tile1} after "count it"`);
				if (tile1 < tile0 + 1) defect('"count it" did not add the card to its drawer', `drawer ${before} stayed ${tile0}`);
			}
		},
		{
			name: 'odd-time-CHECK',
			faults: { odd: 1 },
			expect: /Look into drawer/,
			then: async (page) => {
				// (firmware review 4: the card is NOT counted before this pause; it may be said to lie in a neighbour drawer; here it lies in its own)
				if (!(await visible(page, LIES_NEXT))) defect('No button for "it lies in the neighbour drawer" at "left at an unusual time"', await status(page));
				await click(page, COUNT_IT);
			}
		},
		{
			name: 'odd-time-then-slid-back',
			faults: { odd: 1, slidBack: 1 },
			then: async (page) => {
				// (firmware review 4: the card counted last is read again before the next card is fed)
				await inject(page, { fallLate: 1 });
				await click(page, COUNT_IT);
				await waitFn(page, () => /NOT counted any more/.test(globalThis.__runs.at(-1).message), null, 8000);
				await inject(page, { slidBack: 0, fallLate: 0 });
				await sleep(300);
				const s = await status(page);
				log(`  after slid back: ${s}`);
				await shot(page, 'fault-slid-back-uncounted');
				await totals(page, 'slid back (before taking it off)');
				await mockDo(page, 'takeCardOff');
				await click(page, 'Resume');
				// (the board reads nothing now and asks where the card went: taken out)
				await sleep(600);
				if (await visible(page, 'I took the card off the platform: resume')) await click(page, 'I took the card off the platform: resume');
			}
		},
		{
			name: 'connection-lost-while-looking',
			at: () => globalThis.__runs.at(-1).state === 'looking',
			act: (page) => mockDo(page, 'drop'),
			noPause: true,
			expect: /Connection lost/,
			then: async (page) => {
				await click(page, 'Connect again');
				await sleep(500);
				log(`  after Connect again: ${await status(page)}`);
				await shot(page, 'connected-again');
				await click(page, 'Resume');
			}
		},
		{
			name: 'connection-lost-while-card-falls',
			at: () => globalThis.__mocks.at(-1).gone !== null,
			act: (page) => mockDo(page, 'drop'),
			noPause: true,
			then: async (page) => {
				await click(page, 'Connect again');
				await sleep(600);
				log(`  after Connect again: ${await status(page)}`);
				if (await visible(page, 'Resume')) await click(page, 'Resume');
				else if (await visible(page, 'I took the card off the platform: resume')) {
					await mockDo(page, 'takeCardOff');
					await click(page, 'I took the card off the platform: resume');
				}
			}
		},
		{
			name: 'lost-lines',
			faults: { lostLine: 0.5 },
			noPause: true,
			act: async (page) => {
				await waitDropped(page, (await dropped(page)) + 5, 20000);
			}
		},
		{
			name: 'board-restart-card-fell',
			at: () => globalThis.__mocks.at(-1).gone !== null,
			act: (page) => mockDo(page, 'reset'),
			noPause: true,
			ends: true,
			// (while the connection is down nothing can be known; the red entry must be there right after "Connect again")
			then: async (page) => {
				await click(page, 'Connect again');
				await sleep(800);
				const s = await status(page);
				log(`  after Connect again: ${s}`);
				await shot(page, 'restart-after-connect-again');
				const tr = await totals(page, 'restart, after Connect again');
				if (!/Look into drawer \d+ by hand/.test((await page.locator('div.bad').allInnerTexts()).join(' '))) defect('After "Connect again" to a board that restarted while a card fell, no red entry shows before the owner presses anything (no pairing code: nothing asked count/status)', s.slice(0, 300));
				if (!/holds no run any more/.test(s)) defect('After "Connect again" to a board that restarted, the page does not say that the run is gone', s.slice(0, 300));
				const card = await page.evaluate(() => globalThis.__mocks.at(-1).dropped.at(-1).card);
				if (await visible(page, 'Resume')) {
					await click(page, 'Resume');
					await sleep(800);
					log(`  after Resume: ${await status(page)}`);
					await shot(page, 'restart-after-resume');
				}
				await totals(page, 'restart, after Resume');
				const box = page.locator('div.bad', { hasText: `(card ${card})` });
				if (await box.count()) {
					await box.getByRole('button', { name: /count it/ }).click();
					await sleep(300);
					await shot(page, 'restart-red-confirmed');
				} else defect('No red "look by hand" entry after the board restarted while a card fell', s);
				await totals(page, 'restart, red card counted');
				await driveToGoing(page);
			}
		},
		{
			name: 'program-restart-at-did-not-leave-card-fell',
			faults: { stuck: 1 },
			ends: true,
			then: async (page) => {
				// The board's program restarts (watchdog) at the pause, and the card falls. No pairing code here.
				const card = await page.evaluate(() => globalThis.__mocks.at(-1).cardNumber);
				await page.evaluate(() => globalThis.__mocks.at(-1).restart(true));
				await sleep(300);
				await click(page, 'Connect again');
				await sleep(900);
				const s = await status(page);
				log(`  after Connect again: ${s}`);
				await shot(page, 'program-restart-after-connect-again');
				if (!/holds no run any more/.test(s)) defect('After a restart of the board\'s program, "Connect again" does not say that the run is gone', s.slice(0, 300));
				const box = page.locator('div.bad', { hasText: `(card ${card})` });
				if (!(await box.count())) defect('After a restart of the board\'s program at a "did not leave" pause the fallen card is not red right after "Connect again"', s.slice(0, 300));
				else if (!/restarted while this card was in work/.test(await box.innerText())) defect('The red entry does not carry the board\'s RESTARTED word', (await box.innerText()).replace(/\s+/g, ' '));
				await totals(page, 'program restart, after Connect again');
				if (await box.count()) await box.getByRole('button', { name: /count it/ }).click();
				await sleep(300);
				await totals(page, 'program restart, red card counted');
				await driveToGoing(page);
			}
		},
		{
			name: 'board-restart-card-still-on-platform',
			at: () => globalThis.__mocks.at(-1).state === 'MOVE' && globalThis.__mocks.at(-1).gone === null && globalThis.__mocks.at(-1).platform !== null,
			act: (page) => mockDo(page, 'reset'),
			noPause: true,
			ends: true,
			then: async (page) => {
				await click(page, 'Connect again');
				await sleep(800);
				log(`  after Connect again: ${await status(page)}`);
				const red = await page.locator('div.bad').allInnerTexts();
				log(`  red: ${red.map((x) => x.replace(/\s+/g, ' ')).join(' || ')}`);
				const card = await page.evaluate(() => globalThis.__runs.at(-1).entries.at(-1)?.card);
				const sent = await page.evaluate(() => globalThis.__runs.at(-1).entries.at(-1));
				log(`  entries: ${await page.evaluate(() => JSON.stringify(globalThis.__runs.at(-1).entries.slice(-2).map((e) => ({ card: e.card, sent: e.sent, doneSlot: e.doneSlot, closed: e.closed, pending: e.pending, refused: e.refused }))))}`);
				if (await visible(page, 'Resume')) await click(page, 'Resume');
				await sleep(800);
				await mockDo(page, 'takeCardOff');
				const box = page.locator('div.bad', { hasText: `(card ${card})` });
				if (await box.count()) {
					await box.getByRole('button', { name: 'It is not there' }).click();
					await sleep(300);
				} else defect('A card sent to a drawer when the board restarted (gate tilting, card not yet left) never gets a red "look by hand" entry', `run until stopped; restart while the mock is in MOVE before the card left; Connect again, Resume: entry card ${sent?.card} sent ${sent?.sent} doneSlot ${sent?.doneSlot} stays unconfirmed and silently out of every list (if it fell during the restart, it is lost)`);
				await shot(page, 'restart2-not-there');
				await driveToGoing(page);
			}
		}
	];
	for (const f of faults) {
		if (ONLY && !ONLY.some((o) => f.name.includes(o)) && !ONLY.includes('faults')) continue;
		try {
			await oneFault(page, f);
		} catch (e) {
			log(`  ERROR in fault ${f.name}: ${e.message.split('\n')[0]}`);
			await shot(page, `error-${f.name}`);
			defect(`Step failed at fault "${f.name}": ${e.message.split('\n')[0].slice(0, 120)}`, await status(page));
			await driveToGoing(page);
		}
	}
	// a stuck card that fell meanwhile, then Forget this run: the card must be counted or red
	await driveToGoing(page);
	log('\n### did not leave, it fell meanwhile, then "Forget this run"');
	await inject(page, { stuck: 1 });
	await waitPaused(page);
	await inject(page, { stuck: 0 });
	await mockDo(page, 'fellIn');
	await click(page, 'Forget this run');
	await sleep(600);
	log(`  after forget: ${await status(page)}`);
	log(`  red: ${(await page.locator('div.bad').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')).join(' || ')}`);
	await shot(page, 'forget-with-fallen-stuck-card');
	await totals(page, 'forget with a card that did not leave and then fell');
	{
		// the owner looks: it lies there
		const yes = page.getByRole('button', { name: /^It lies in drawer \d+: count it$/ });
		if (await yes.count()) await yes.first().click();
		else defect('"Forget this run" at a "did not leave" pause after the card fell: no red entry for the card', await status(page));
		await sleep(200);
		await totals(page, 'forget with a fallen card, red card counted');
	}
	await driveToGoing(page);
	log('\n### did not leave, then "Forget this run"');
	await inject(page, { stuck: 1 });
	await waitPaused(page);
	await inject(page, { stuck: 0 });
	await click(page, 'Forget this run');
	await sleep(500);
	log(`  after forget: ${await status(page)}`);
	log(`  red: ${(await page.locator('div.bad').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')).join(' || ')}`);
	await shot(page, 'forget-with-stuck-card');
	if (!(await page.getByRole('button', { name: 'It is not there' }).count())) defect('"Forget this run" at a "did not leave" pause: the card is not on the red list (it may fall later)', await status(page));
	await totals(page, 'forget with a card that did not leave');
	await mockDo(page, 'takeCardOff');
	const no = page.getByRole('button', { name: 'It is not there' });
	if (await no.count()) await no.first().click();
	await sleep(200);
	await totals(page, 'forget, red card answered "not there"');
	const logText = await page.evaluate(() => globalThis.__runs.at(-1).log.join('\n'));
	fs.writeFileSync(path.join(OUT, 'faults-machine-lines.txt'), logText);
	await ctx.close();
}

/** Clicks whatever gets the run going again; names what it clicked. */
async function driveToGoing(page) {
	for (let i = 0; i < 12; i++) {
		const s = await st(page);
		if (['feeding', 'looking', 'moving'].includes(s)) return;
		for (const [name, pre] of [
			['Connect again'],
			['Platform is empty: set level'],
			['Both are level, platform is empty'],
			// (after a power cut in a run the board starts nothing until the drawers are named; the page starts again by itself)
			[UNSURE_COUNTS],
			['Start'],
			['Start again'],
			['Resume', 'takeCardOff'],
			['I took the card off the platform: resume', 'takeCardOff']
		]) {
			if (await visible(page, name)) {
				if (pre) await mockDo(page, pre);
				log(`  (clicked "${name}" to go on)`);
				await click(page, name).catch(() => {});
				await sleep(400);
				break;
			}
		}
		await sleep(200);
	}
}

async function scenarioFull() {
	log('\n## Drawer full (capacity 2 everywhere)');
	const { ctx, page } = await newCtx();
	await page.goto(BASE + '/run');
	await waitFn(page, () => !!localStorage.getItem('sort-settings-v1'), null, 5000);
	await page.evaluate(() => {
		const s = JSON.parse(localStorage.getItem('sort-settings-v1'));
		s.settings.capacity = new Array(10).fill(2);
		localStorage.setItem('sort-settings-v1', JSON.stringify(s));
	});
	await connectPlain(page, { count: 0 });
	await click(page, 'Start');
	const ok = await waitFn(page, () => /is full/.test(globalThis.__runs.at(-1).message), null, 60000);
	await sleep(300);
	const s = await status(page);
	log(`  screen: ${s}`);
	await shot(page, 'drawer-full');
	if (!ok) defect('No "drawer is full" pause with capacity 2', s);
	await totals(page, 'drawer full');
	const d = Number((await page.evaluate(() => globalThis.__runs.at(-1).message)).match(/drawer (\d+) is full/)?.[1]);
	const b = btn(page, new RegExp(`^I emptied drawer ${d} `), false);
	if (await b.count()) {
		await b.first().click();
		await emptyDrawerPhys(page, d);
	} else defect(`No "I emptied drawer ${d}" button at the full-drawer pause`, s);
	await click(page, 'All drawers are in: resume');
	await sleep(600);
	log(`  after resume: ${await status(page)}`);
	await waitDropped(page, (await dropped(page)) + 1, 10000);
	const where = await page.evaluate(() => globalThis.__mocks.at(-1).dropped.at(-1));
	log(`  next card dropped: card ${where.card} into ${where.slot}`);
	await shot(page, 'drawer-full-resumed');
	if (await visible(page, 'Stop')) await click(page, 'Stop').catch(() => {});
	await waitPaused(page);
	await totals(page, 'drawer full, stopped');
	await ctx.close();
}

async function scenarioReload() {
	log('\n## Reload in the middle of a run, then Connect');
	const { ctx, page } = await newCtx();
	await connectPlain(page, { count: 0 });
	await click(page, 'Start');
	await waitDropped(page, 3);
	await waitFn(page, () => globalThis.__mocks.at(-1).gone !== null, null, 8000);
	const snap = await page.evaluate(() => {
		const m = globalThis.__mocks.at(-1);
		return { phys: m.drawers.slice(1).map((d) => d.length), card: m.gone?.card, slot: m.gone?.slot };
	});
	const phys = snap.phys;
	const before = { tiles: await page.locator('.tile .count').allTextContents() };
	log(`  reload while card ${snap.card} falls into ${snap.slot}; physical ${phys.join(',')}`);
	await page.reload();
	await sleep(500);
	await shot(page, 'reload-before-connect');
	const tilesAfter = (await page.locator('.tile .count').allTextContents()).map((x) => parseInt(x, 10));
	log(`  tiles after reload (before connect): ${tilesAfter.join(',')} (before reload ${before.tiles.join(',')})`);
	await page.locator('label:has-text("Machine") select').selectOption('mock');
	await page.locator('label:has-text("Eyes") select').selectOption('pretend');
	await click(page, 'Connect');
	await sleep(1000);
	const s = await status(page);
	log(`  after Connect: ${s}`);
	const red = await page.locator('div.bad').allInnerTexts();
	log(`  red: ${red.map((x) => x.replace(/\s+/g, ' ')).join(' || ')}`);
	await shot(page, 'reload-after-connect');
	// the new pretend machine is a fresh board: copy the old physical drawers in, so the totals compare
	const sumBefore = phys.reduce((a, b) => a + b, 0);
	const tilesNow = (await page.locator('.tile .count').allTextContents()).map((x) => parseInt(x, 10));
	const redNow = red.filter((x) => /Look into drawer \d+ by hand/.test(x)).length;
	log(`  physical cards in drawers ${sumBefore}; page counts ${tilesNow.reduce((a, b) => a + b, 0)} + red ${redNow}`);
	if (tilesNow.reduce((a, b) => a + b, 0) + redNow !== sumBefore) defect('After a reload in mid-run, drawers + red list differ from the cards in the drawers', `physical ${phys.join(',')}, page ${tilesNow.join(',')}, red ${redNow}`);
	const yes = page.getByRole('button', { name: /^It lies in drawer \d+: count it$/ });
	if (await yes.count()) await yes.first().click();
	await driveToGoing(page);
	await waitDropped(page, 2);
	await shot(page, 'reload-running-again');
	// reload while paused with a card that did not leave
	log('\n### reload while paused at "did not leave"');
	await inject(page, { stuck: 1 });
	await waitPaused(page);
	await inject(page, { stuck: 0 });
	await page.reload();
	await page.locator('label:has-text("Machine") select').selectOption('mock');
	await page.locator('label:has-text("Eyes") select').selectOption('pretend');
	await click(page, 'Connect');
	await sleep(1000);
	log(`  after Connect: ${await status(page)}`);
	const red2 = await page.locator('div.bad').allInnerTexts();
	log(`  red: ${red2.map((x) => x.replace(/\s+/g, ' ')).join(' || ')}`);
	await shot(page, 'reload-paused-stuck');
	let red3 = red2;
	if (!red2.some((x) => /Look into drawer/.test(x))) {
		await click(page, 'Platform is empty: set level').catch(() => {});
		await sleep(300);
		await click(page, 'Both are level, platform is empty').catch(() => {});
		await sleep(800);
		red3 = await page.locator('div.bad').allInnerTexts();
		log(`  after the level steps: ${await status(page)}; red: ${red3.join(' || ')}`);
		await shot(page, 'reload-paused-stuck-after-level');
		defect('A card that "did not leave" (pause) is not in the red list after reload + Connect', `${red3.some((x) => /Look into drawer/.test(x)) ? 'it shows only after the level steps' : 'not even after the level steps'}: Start, pause "did not leave", reload, Connect`);
	}
	await ctx.close();
}

async function scenarioConnect() {
	log('\n## Connect screen: ways to the machine, Wi-Fi address, iPhone in Safari, wording check');
	const options = (page) => page.locator('label:has-text("Machine") select option').evaluateAll((os) => os.map((o) => `${o.textContent.trim()}${o.disabled ? ' [off]' : ''}`));
	const connectBtn = (page) => page.getByRole('button', { name: 'Connect', exact: true });
	{
		const { ctx, page } = await newCtx();
		await page.goto(BASE + '/run');
		await page.waitForSelector('label:has-text("Machine") select option', { state: 'attached' });
		const list = await options(page);
		log(`  this browser: Machine list: ${list.join(' | ')}`);
		if (!list.some((o) => /^Wi-Fi/.test(o))) defect('Connect screen: no Wi-Fi entry in the Machine list of a browser that has WebSocket', list.join(' | '));
		await page.locator('label:has-text("Machine") select').selectOption('ws');
		const field = page.getByLabel("Machine's Wi-Fi address");
		if (!(await field.isVisible())) defect('Connect screen: Wi-Fi chosen, but no address field', '');
		else {
			if (!(await connectBtn(page).isDisabled())) defect('Connect screen: Wi-Fi with an empty address offers Connect', '');
			await shot(page, 'connect-wifi-empty');
			await field.fill('not an address !!');
			await sleep(150);
			const words = (await page.locator('.advice, p.why').allInnerTexts()).join(' | ');
			log(`  wrong address: ${words}`);
			if (!(await connectBtn(page).isDisabled()) || !/is not an address/.test(words)) defect('Connect screen: a wrong Wi-Fi address is not refused in plain words', words.slice(0, 300));
			await shot(page, 'connect-wifi-wrong');
			// nobody listens there: the try must end with a message, and the address is kept
			await field.fill('localhost:9');
			await sleep(150);
			if (await connectBtn(page).isDisabled()) defect('Connect screen: a good Wi-Fi address (localhost:9 from an http page) leaves Connect off', (await page.locator('main').innerText()).slice(0, 300));
			else {
				await connectBtn(page).click();
				await waitFn(page, () => document.querySelector('p.bad') !== null, null, 15000);
				const err = (await page.locator('p.bad').allInnerTexts()).join(' | ');
				log(`  Wi-Fi to an address where nobody listens: ${err}`);
				if (!err) defect('Connect screen: a Wi-Fi connection that fails shows no message', '');
				page.errors.length = 0; // (the browser's own console line about the refused connection)
				await shot(page, 'connect-wifi-nobody');
				await page.reload();
				await page.locator('label:has-text("Machine") select').selectOption('ws');
				const kept = await page.getByLabel("Machine's Wi-Fi address").inputValue();
				if (kept !== 'localhost:9') defect('Connect screen: the Wi-Fi address is not kept over a reload', `field holds "${kept}"`);
			}
		}
		// the wording check: the pretend board says another number
		await page.locator('label:has-text("Machine") select').selectOption('mock');
		await page.locator('label:has-text("Eyes") select').selectOption('pretend');
		await click(page, 'Connect');
		await sleep(600);
		await homeSteps(page);
		for (const [n, want] of [[99, /page is older.*Load the page anew/s], [0, /firmware is older.*Update the machine's firmware/s]]) {
			await page.evaluate((v) => {
				const m = globalThis.__mocks.at(-1);
				m.options.proto = v;
				return m.send('status');
			}, n);
			await sleep(300);
			const s = await status(page);
			log(`  board says proto ${n}: ${s.slice(0, 260)}`);
			if (!want.test(s)) defect(`Wording check: board says proto ${n}, the page does not say what to do`, s.slice(0, 300));
			if (!(await btn(page, 'Start').isDisabled())) defect(`Wording check: board says proto ${n}, Start is still offered`, s.slice(0, 200));
			await shot(page, `connect-proto-${n}`);
		}
		await ctx.close();
	}
	{
		// The check fails closed: a board that gives no answer to the page's hello (older firmware) cannot be started.
		const { ctx, page } = await newCtx();
		await page.goto(BASE + '/run');
		await page.locator('label:has-text("Machine") select').selectOption('mock');
		await page.locator('label:has-text("Eyes") select').selectOption('pretend');
		await page.evaluate(() => {
			// (the pretend machine is made when Connect is pressed: its `proto` is taken away the moment it exists)
			const list = (globalThis.__mocks ??= []);
			const push = list.push.bind(list);
			list.push = (m) => (queueMicrotask(() => (m.options.proto = null)), push(m));
		});
		await click(page, 'Connect');
		await sleep(3200);
		await homeSteps(page).catch(() => {});
		const s = await status(page);
		log(`  board without an answer to hello: ${s.slice(0, 300)}`);
		if (!/did not answer.*firmware is older than this page/s.test(s)) defect('Wording check: a board that does not answer hello: the page does not say so', s.slice(0, 300));
		const start = btn(page, 'Start');
		if ((await start.isVisible().catch(() => false)) && !(await start.isDisabled())) defect('Wording check: a board that does not answer hello can still be started (the check fails open)', s.slice(0, 200));
		await shot(page, 'connect-no-proto-answer');
		await ctx.close();
	}
	{
		// One tab owns the run: a second tab of the run page stores nothing and offers no Connect.
		const { ctx, page } = await newCtx();
		await connectPlain(page, { count: 4 });
		const second = await ctx.newPage();
		second.dialogs = [];
		await second.goto(BASE + '/run');
		await sleep(1500);
		const text = await second.locator('main').innerText();
		log(`  second tab: ${text.replace(/\s+/g, ' ').slice(0, 200)}`);
		if (!/The run is open in another tab/.test(text)) defect('A second tab of the run page does not say that the run is open in another tab', text.slice(0, 200));
		if (await btn(second, 'Connect').isVisible().catch(() => false)) defect('A second tab of the run page offers Connect', text.slice(0, 200));
		await second.screenshot({ path: path.join(OUT, 'shots', 'connect-second-tab.png') }).catch(() => {});
		// It must not have written the session log: run 4 cards in the first tab, close the second, compare.
		await click(page, 'Start');
		await waitFn(page, () => globalThis.__runs.at(-1)?.state === 'finished', null, 30000);
		await sleep(2300);
		const before = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory-v1') ?? '{"log":[]}').log.length);
		await second.close();
		await sleep(300);
		const after = await page.evaluate(() => JSON.parse(localStorage.getItem('inventory-v1') ?? '{"log":[]}').log.length);
		log(`  session log rows stored: ${before} before the second tab closed, ${after} after`);
		if (before < 4 || after !== before) defect('Closing a second tab changed the stored session log', `${before} -> ${after}`);
		// With the first tab gone, a new one owns the run.
		await page.close();
		const third = await ctx.newPage();
		await third.goto(BASE + '/run');
		await sleep(1200);
		if (!(await btn(third, 'Connect').isVisible().catch(() => false))) defect('After the owning tab was closed a new tab cannot take the run', (await third.locator('main').innerText()).slice(0, 200));
		await ctx.close();
	}
	{
		// An iPhone in Safari: no Bluetooth, no cable (taken away here; the engine is still Chromium).
		const { ctx, page } = await newCtx({
			ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
			init: () => {
				delete Navigator.prototype.bluetooth;
				delete Navigator.prototype.serial;
			}
		});
		await page.goto(BASE + '/run');
		await page.waitForSelector('label:has-text("Machine") select option', { state: 'attached' });
		const list = await options(page);
		const words = await page.locator('main').innerText();
		const chosen = await page.locator('label:has-text("Machine") select').inputValue();
		log(`  iPhone in Safari: Machine list: ${list.join(' | ')}; chosen: ${chosen}`);
		log(`  advice: ${(await page.locator('.advice').allInnerTexts()).join(' / ').replace(/\s+/g, ' ').slice(0, 500)}`);
		if (!/Bluefy/.test(words) || !/cannot use Bluetooth from a web page/.test(words)) defect('iPhone in Safari: the connect screen does not say in plain words what to do (helper browser)', words.slice(0, 300));
		if (!list.some((o) => /^Bluetooth: not in Safari on iPhone \[off\]/.test(o))) defect('iPhone in Safari: Bluetooth is not marked as impossible in the Machine list', list.join(' | '));
		if (chosen === 'ble' || chosen === 'serial') defect('iPhone in Safari: a way that cannot work is chosen', chosen);
		await shot(page, 'connect-iphone-safari');
		await page.locator('label:has-text("Machine") select').selectOption('ws');
		await page.getByLabel("Machine's Wi-Fi address").fill('192.168.4.1');
		await sleep(150);
		log(`  iPhone, Wi-Fi 192.168.4.1 from this page (${new URL(BASE).protocol}): Connect ${(await connectBtn(page).isDisabled()) ? 'off' : 'on'}; ${(await page.locator('.advice.bad').allInnerTexts()).join(' ')}`);
		await shot(page, 'connect-iphone-wifi');
		await ctx.close();
	}
}

async function scenarioSettings() {
	log('\n## Strict and name check (need the camera: a made-up dock set-up and Chromium\'s fake camera)');
	const dock = JSON.stringify({ toPicture: [6, 0, 40, 0, 6, 30, 0, 0, 1], width: 640, height: 480, pxPerMm: 6, empty: null, dock: {}, geometry: {}, zoom: null });
	const { ctx, page } = await newCtx({ storage: { 'dock-setup-v1': dock } });
	await page.goto(BASE + '/run');
	const eyes = await page.locator('label:has-text("Eyes") select').inputValue();
	log(`  eyes by default: ${eyes}`);
	await page.locator('label:has-text("Machine") select').selectOption('mock');
	await page.locator('label:has-text("Eyes") select').selectOption('camera');
	await click(page, 'Connect');
	await sleep(1500);
	log(`  after Connect: ${await status(page)}; error: ${(await page.locator('p.bad').allInnerTexts()).join(' | ')}`);
	const name = page.getByLabel('Check the name on the card');
	const strict = page.getByLabel(/Strict/);
	log(`  name check visible ${await name.isVisible()} checked ${await name.isChecked().catch(() => '?')}; strict visible ${await strict.isVisible()} checked ${await strict.isChecked().catch(() => '?')}`);
	await shot(page, 'settings-camera');
	if (await strict.isVisible()) {
		await strict.uncheck();
		await name.uncheck();
		// The made-up dock set-up must fit the fake camera's picture, or the page (rightly) stops at the first card.
		const size = await page.evaluate(() => {
			const v = document.querySelector('video');
			return v && v.videoWidth ? { w: v.videoWidth, h: v.videoHeight } : null;
		});
		if (size) {
			const k = size.w / 640;
			await page.evaluate((d) => localStorage.setItem('dock-setup-v1', d), JSON.stringify({ toPicture: [6 * k, 0, 40 * k, 0, 6 * k, 30 * k, 0, 0, 1], width: size.w, height: size.h, pxPerMm: 6 * k, empty: null, dock: {}, geometry: {}, zoom: null }));
			log(`  fake camera picture ${size.w}x${size.h}: dock set-up made to fit`);
		}
		await page.reload();
		await page.locator('label:has-text("Machine") select').selectOption('mock');
		await click(page, 'Connect');
		await sleep(1500);
		const n2 = await name.isChecked().catch(() => null);
		const s2 = await strict.isChecked().catch(() => null);
		log(`  after reload: name check ${n2}, strict ${s2}`);
		if (n2 !== false || s2 !== false) defect('Strict / name check not kept over a reload', `name ${n2} strict ${s2}`);
		await strict.check();
		await name.check();
		await homeSteps(page);
		await page.locator('label:has-text("Cards (0") input').fill('2');
		page.drawersEmpty = true;
		await btn(page, 'Start').click({ timeout: 60000 }).catch((e) => log('  start failed', e.message.split('\n')[0]));
		const done = await waitFn(page, () => ['finished', 'paused'].includes(globalThis.__runs.at(-1)?.state), null, 150000);
		log(`  camera run (fake picture): ${done ? '' : 'NOT DONE in 150 s; '}${await status(page)}`);
		log(`  reader line: ${await page.locator('p.note', { hasText: 'Text reader' }).innerText().catch(() => '(none)')}`);
		await shot(page, 'settings-camera-run');
		if (!done || (await st(page)) !== 'finished') defect('Camera mode (fake picture, nothing to read): the run of 2 cards did not finish with both cards in the reject drawer', await status(page));
		await totals(page, 'camera run with fake picture');
	}
	// with the pretend camera the two settings are hidden: say so
	await ctx.close();
}

async function scenarioOffline() {
	log('\n## Offline reload through the service worker');
	const { ctx, page } = await newCtx({ patch: false, block: false });
	await page.goto(BASE + '/run');
	await page.evaluate(() => Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 20000))]));
	// wait until the cache is filled and stable
	let last = -1;
	for (let i = 0; i < 60; i++) {
		const n = await page.evaluate(async () => {
			let k = 0;
			for (const name of await caches.keys()) k += (await (await caches.open(name)).keys()).length;
			return k;
		});
		if (n === last && n > 0) break;
		last = n;
		await sleep(1000);
	}
	log(`  cached entries: ${last}; controlled: ${await page.evaluate(() => !!navigator.serviceWorker.controller)}`);
	if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) {
		await page.reload();
		await sleep(500);
	}
	await ctx.setOffline(true);
	for (const p of ['/run', '/sort', '/dock', '/probe', '/arm', '/']) {
		try {
			await page.goto(BASE + p, { timeout: 15000 });
			await sleep(800);
			const h1 = await page.locator('h1').first().innerText().catch(() => '(no h1)');
			log(`  offline ${p}: h1 "${h1}"`);
			if (h1 === '(no h1)') defect(`Offline: ${p} does not load`, 'visit online once, wait for the cache, go offline, open the page');
			await shot(page, `offline-${p === '/' ? 'home' : p.slice(1)}`);
		} catch (e) {
			log(`  offline ${p}: FAILED ${e.message.split('\n')[0]}`);
			defect(`Offline: ${p} does not load`, e.message.split('\n')[0]);
		}
	}
	await page.reload().catch((e) => defect('Offline reload failed', e.message));
	await sleep(600);
	log(`  offline reload of ${page.url()}: h1 "${await page.locator('h1').first().innerText().catch(() => '(none)')}"`);
	// a pretend run offline
	try {
		await connectPlain(page, { count: 3 });
		await click(page, 'Start');
		const ok = await page.waitForFunction(() => /Finished/.test(document.querySelector('section.status')?.innerText ?? ''), null, { timeout: 40000 }).then(() => true, () => false);
		log(`  pretend run offline finished: ${ok}`);
		await shot(page, 'offline-run');
	} catch (e) {
		log(`  pretend run offline: ${e.message.split('\n')[0]}`);
	}
	await ctx.close();
}

async function scenarioPages() {
	log('\n## Pages at 412 x 915: console errors and overflow');
	const { ctx, page } = await newCtx({ patch: false });
	for (const p of ['/', '/probe', '/arm', '/dock', '/sort', '/run', '/ocr-test']) {
		await page.goto(BASE + p);
		await sleep(2500);
		log(`  ${p}: h1 "${await page.locator('h1').first().innerText().catch(() => '(none)')}"`);
		await shot(page, `page-${p === '/' ? 'home' : p.slice(1)}`);
	}
	// sort page: every mode
	await page.goto(BASE + '/sort');
	const sel = page.locator('select').first();
	const opts = await sel.locator('option').allInnerTexts().catch(() => []);
	for (let i = 0; i < opts.length; i++) {
		await sel.selectOption({ index: i }).catch(() => {});
		await sleep(300);
		await shot(page, `sort-mode-${i}`);
	}
	await ctx.close();
}

async function scenarioAgain() {
	log('\n## Two runs in a row without emptying the drawers (Start again)');
	const { ctx, page } = await newCtx();
	await connectPlain(page, { count: 4 });
	await click(page, 'Start');
	await waitFn(page, () => globalThis.__runs.at(-1)?.state === 'finished', null, 40000);
	await totals(page, 'first run of 4');
	await click(page, 'Start again');
	await sleep(300);
	await shot(page, 'again-just-started');
	await waitFn(page, () => globalThis.__runs.at(-1)?.state === 'finished', null, 40000);
	await shot(page, 'again-second-finished');
	const t = await totals(page, 'second run of 4 (Start again, drawers not emptied)');
	if (t.tiles.reduce((a, b) => a + b, 0) < 8) defect('"Start again" wipes the drawer counts of the cards still in the drawers (the session log keeps them), so "drawer full" can no longer work', `run 4 cards, Finished, Start again, 4 cards: tiles show ${t.tiles.reduce((a, b) => a + b, 0)} cards, the drawers hold 8, the session log ${t.logRows}`);
	await ctx.close();
}

async function scenarioSim() {
	for (const [mode, seed] of [['domain', 7], ['rarity', 8], ['value', 9]]) {
		log(`\n## Simulation /run?sim=${seed}&cards=60, sort by ${mode} (random faults of simulate.ts)`);
		const { ctx, page } = await newCtx({ patch: false });
		await page.goto(BASE + '/run');
		await waitFn(page, () => !!localStorage.getItem('sort-settings-v1'), null, 5000);
		await page.evaluate((mode) => {
			const s = JSON.parse(localStorage.getItem('sort-settings-v1'));
			s.mode = mode;
			localStorage.setItem('sort-settings-v1', JSON.stringify(s));
		}, mode);
		await page.goto(`${BASE}/run?sim=${seed}&cards=60`);
		await click(page, 'Connect');
		await click(page, 'Platform is empty: set level');
		await click(page, 'Both are level, platform is empty');
		await sleep(50);
		if (await btn(page, 'Start').isDisabled()) {
			log(`  Start disabled: ${await status(page)} (the default set-and-number tables have no ranges)`);
			await ctx.close();
			continue;
		}
		await click(page, 'Start');
		const t0 = Date.now();
		const clicks = {};
		const tick = (k) => (clicks[k] = (clicks[k] ?? 0) + 1);
		let shots = 0;
		for (;;) {
			if (Date.now() - t0 > 240000) {
				defect(`Simulation ${mode} did not end in 4 min`, await status(page));
				break;
			}
			const s = await page.evaluate(() => ({ done: window.__sim.done(), state: window.__sim.run.state }));
			if (s.done) break;
			const tryClick = async (name, pre) => {
				if (!(await visible(page, name))) return false;
				if (pre) await page.evaluate(pre);
				await click(page, name).catch(() => {});
				tick(name);
				return true;
			};
			if (s.state === 'paused' && shots < 2 && Math.random() < 0.15) {
				shots++;
				await shot(page, `sim-${mode}-pause`);
			}
			if (await tryClick('Platform is empty: set level')) continue;
			if (await tryClick('Both are level, platform is empty')) continue;
			if (await tryClick('All drawers are in: resume')) continue;
			if (await tryClick('Connect again')) continue;
			if (await tryClick('Send the code')) continue;
			// "left at an unusual time": in the simulation the card lies where it was counted
			if (await visible(page, LIES)) {
				await btn(page, LIES).first().click({ timeout: 3000 }).catch(() => {});
				continue;
			}
			// firmware review 4: left at an unusual time and NOT counted; in the simulation the card lies in its own drawer
			if (await visible(page, LIES_NEXT)) {
				await tryClick(COUNT_IT);
				continue;
			}
			// firmware review 5: the board asks whether a card came out of a drawer mouth or the pipe; here none did
			if (await tryClick('No card came out of a drawer mouth or the pipe: it stays counted')) continue;
			// the feeder stopped with cards left (a pretend jam)
			if (await tryClick('Cards are left: resume')) continue;
			if (await visible(page, 'I took the card off the platform: resume')) {
				// tell the truth: did it fall?
				const fell = Math.random() < 0.4;
				if (fell) await page.evaluate(() => window.__sim.machine.fellIn());
				else await page.evaluate(() => window.__sim.machine.takeCardOff());
				const onPlat = await page.evaluate(() => window.__sim.machine.platform !== null);
				await tryClick(onPlat || !fell ? 'I took the card off the platform: resume' : COUNT_IT, onPlat ? '() => window.__sim.machine.takeCardOff()' : null);
				continue;
			}
			if (await visible(page, 'Resume')) {
				if (Math.random() < 0.7) await page.evaluate(() => window.__sim.machine.takeCardOff());
				await tryClick('Resume');
			}
			// red list: answer truthfully from the machine's drawers
			const reds = await page.evaluate(() =>
				window.__sim.run.doubts.map((e) => ({ card: e.card, slot: e.sent, there: window.__sim.machine.drawers[e.sent]?.includes(e.tag) }))
			);
			for (const r of reds) {
				const box = page.locator('div.bad', { hasText: `(card ${r.card})` }).first();
				if (await box.count()) {
					await box.getByRole('button', { name: r.there ? /count it/ : /not there/ }).click().catch(() => {});
					tick(r.there ? 'red: count it' : 'red: not there');
				}
			}
			await sleep(20);
		}
		await sleep(400);
		const rep = await page.evaluate(() => window.__sim.report());
		const tiles = (await page.locator('.tile .count').allTextContents()).map((x) => parseInt(x, 10));
		const drawers = await page.evaluate(() => window.__sim.machine.drawers.slice(1).map((d) => d.length));
		const reds = await page.locator('div.bad', { hasText: 'by hand' }).count();
		log(`  ${Math.round((Date.now() - t0) / 1000)} s; clicks ${JSON.stringify(clicks)}`);
		log(`  report: sorted ${rep.sorted} rejected ${rep.rejected} left ${rep.left} pauses ${rep.pauses} drops ${rep.drops} finished ${rep.finished} "${rep.finishedLine}"`);
		log(`  page drawers ${tiles.join(',')} | machine drawers ${drawers.join(',')} | red ${reds}`);
		if (rep.violations.length) defect(`Simulation ${mode}: ${rep.violations.length} violations, first: ${rep.violations[0]}`, `/run?sim=${seed}&cards=60, mode ${mode}`);
		if (tiles.join() !== drawers.join()) defect(`Simulation ${mode} (seed ${seed}): page drawers ${tiles.join(',')} differ from machine ${drawers.join(',')} (red list ${reds})`, `/run?sim=${seed}&cards=60 with sort mode ${mode}, driven as in run-e2e.cjs scenarioSim`);
		await shot(page, `sim-${mode}-end`);
		await ctx.close();
	}
}

(async () => {
	browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--renderer-process-limit=2'] });
	if (!BASE) BASE = await serveCopy();
	log(`e2e run of ${BASE} at ${new Date().toISOString()}; build ${fs.readFileSync(process.env.VERSION_FILE || path.join(__dirname, '../../build/_app/version.json'), 'utf8').trim()}`);
	const all = { pages: scenarioPages, connect: scenarioConnect, modes: scenarioModes, passes: scenarioPasses, pause: scenarioPause, faults: scenarioFaults, full: scenarioFull, again: scenarioAgain, reload: scenarioReload, settings: scenarioSettings, offline: scenarioOffline, sim: scenarioSim };
	for (const [k, f] of Object.entries(all)) {
		if (ONLY && !ONLY.includes(k) && !(k === 'faults' && ONLY.some((o) => !all[o]))) continue;
		try {
			await f();
		} catch (e) {
			log(`  SCENARIO ${k} FAILED: ${e.stack.split('\n').slice(0, 3).join(' ')}`);
			defect(`Scenario ${k} broke off: ${e.message.split('\n')[0].slice(0, 150)}`, 'see results.txt');
		}
		flush();
	}
	await browser.close();
	flush();
	if (served) {
		served.server.close();
		fs.rmSync(served.dir, { recursive: true, force: true });
	}
	console.log(`${defects.length} defect(s); results in ${path.join(OUT, 'results.txt')}`);
	process.exit(defects.length ? 1 : 0);
})().catch((e) => {
	console.error(e);
	flush();
	process.exit(1);
});
