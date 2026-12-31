// Makes contact sheets from the screenshots of the browser check.
//   node scripts/e2e/design-sheet.cjs pairs  <before dir> <after dir> <out.png> [name filter]
//   node scripts/e2e/design-sheet.cjs single <dir> <out prefix> [per sheet]
// Every picture is shown from its top, 412 x 915 (the phone's screen), scaled down.
// Playwright lives outside the app (see the head of run-e2e.cjs).
const fs = require('fs');
const path = require('path');
const os = require('os');
const PW = [process.env.PW, path.join(os.homedir(), '.cache/e2e-playwright/node_modules/playwright-core'), '/tmp/claude-1000/s/137634764451/scratchpad/pw/node_modules/playwright-core'].filter(Boolean).find((p) => fs.existsSync(path.join(p, 'package.json')));
if (!PW) throw new Error('playwright-core not found: see the head of run-e2e.cjs');
const { chromium } = require(PW);
const SHELLS = path.join(os.homedir(), '.cache/ms-playwright');
const CHROME = process.env.CHROME || fs.readdirSync(SHELLS).filter((d) => d.startsWith('chromium_headless_shell-')).sort().map((d) => path.join(SHELLS, d, 'chrome-headless-shell-linux64/chrome-headless-shell')).filter((f) => fs.existsSync(f)).at(-1);
const [mode, a, b, c, d] = process.argv.slice(2);
const W = Number(process.env.CELL || 206);
const H = Math.round((W * 915) / 412);
const css = `body{margin:0;padding:12px;background:#e9ecf2;font:12px system-ui,sans-serif;color:#1d2330}
.grid{display:flex;flex-wrap:wrap;gap:14px}
.cell{background:#fff;border-radius:8px;padding:6px;box-shadow:0 1px 3px #0002}
.cell p{margin:0 0 4px;max-width:${mode === 'pairs' ? 2 * W + 6 : W}px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.pair{display:flex;gap:6px}
.shot{width:${W}px;height:${H}px;overflow:hidden;border:1px solid #c9cfdb;background:#f4f5f8}
.shot img{width:${W}px;display:block}
.tag{font-size:10px;color:#566}`;
const img = (file) => (fs.existsSync(file) ? `<div class="shot"><img src="file://${file}"></div>` : `<div class="shot"></div>`);
(async () => {
	const browser = await chromium.launch({ executablePath: CHROME });
	const render = async (html, out, width) => {
		const page = await browser.newPage({ viewport: { width, height: 800 } });
		const tmp = path.join(os.tmpdir(), `sheet-${process.pid}-${Date.now()}.html`);
		fs.writeFileSync(tmp, `<!doctype html><meta charset="utf-8"><style>${css}</style>${html}`);
		await page.goto('file://' + tmp);
		await page.waitForLoadState('networkidle');
		await page.screenshot({ path: out, fullPage: true });
		fs.unlinkSync(tmp);
		await page.close();
	};
	if (mode === 'pairs') {
		const names = fs.readdirSync(path.resolve(b)).filter((f) => f.endsWith('.png') && (!d || new RegExp(d).test(f))).sort();
		const cells = names.map((n) => `<div class="cell"><p>${n.replace(/\.png$/, '')} <span class="tag">before | after</span></p><div class="pair">${img(path.resolve(a, n))}${img(path.resolve(b, n))}</div></div>`);
		await render(`<div class="grid">${cells.join('')}</div>`, c, Number(process.env.SHEET_W || 4 * (2 * W + 32) + 24));
	} else {
		const per = Number(c2() || 12);
		const names = fs.readdirSync(path.resolve(a)).filter((f) => f.endsWith('.png')).sort();
		for (let i = 0; i * per < names.length; i++) {
			const cells = names.slice(i * per, (i + 1) * per).map((n) => `<div class="cell"><p>${n.replace(/\.png$/, '')}</p>${img(path.resolve(a, n))}</div>`);
			await render(`<div class="grid">${cells.join('')}</div>`, `${b}-${String(i + 1).padStart(2, '0')}.png`, 6 * (W + 26) + 24);
		}
	}
	await browser.close();
	function c2() {
		return c;
	}
})();
