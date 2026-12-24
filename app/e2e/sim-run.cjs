// Drives /run?sim=<seed>&cards=<n> in headless Chromium: the real page, its real buttons,
// the pretend machine with random faults. Prints the simulation's own report.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');
(async () => {
  const base = process.env.BASE || 'http://localhost:4173/tcg-card-sorter';
  const seed = process.env.SEED || '7', cards = process.env.CARDS || '500';
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.goto(`${base}/run?sim=${seed}&cards=${cards}`);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Platform is empty: set level' }).click();
  await page.getByRole('button', { name: 'Both are level, platform is empty' }).click();
  await page.waitForTimeout(50);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const t0 = Date.now();
  let clicks = { resume: 0, again: 0, code: 0 }, shot = false, shotRun = false;
  for (;;) {
    if (Date.now() - t0 > 600000) throw new Error('took too long');
    const state = await page.evaluate(() => { const s = window.__sim; return { done: s.done(), state: s.run.state, n: s.machine.dropped.length }; });
    if (state.done) break;
    if (!shotRun && state.n > 30 && state.state !== 'paused') { await page.screenshot({ path: __dirname + '/shot-sim-running.png' }); shotRun = true; }
    const homeBtn = page.getByRole('button', { name: 'Platform is empty: set level' });
    if (await homeBtn.isVisible()) { await homeBtn.click(); continue; }
    const levelBtn = page.getByRole('button', { name: 'Both are level, platform is empty' });
    if (await levelBtn.isVisible()) { await levelBtn.click(); continue; }
    const back = page.getByRole('button', { name: 'All drawers are in: resume' });
    if (await back.isVisible()) { await back.click().catch(() => {}); clicks.resume++; await page.waitForTimeout(15); continue; }
    const again = page.getByRole('button', { name: 'Connect again' });
    const code = page.getByRole('button', { name: 'Send the code' });
    const resume = page.getByRole('button', { name: 'Resume', exact: true });
    if (await again.isVisible()) { await again.click(); clicks.again++; }
    else if (await code.isVisible()) { await code.click(); clicks.code++; }
    else if (await resume.isVisible()) {
      if (!shot && state.n > 20) { await page.screenshot({ path: __dirname + '/shot-sim-paused.png' }); shot = true; }
      // The person takes the card off, as the screen says (not always).
      if (Math.random() < 0.7) await page.evaluate(() => window.__sim.machine.takeCardOff());
      await resume.click().catch(() => {}); clicks.resume++;
    }
    await page.waitForTimeout(15);
  }
  await page.waitForTimeout(300);
  const report = await page.evaluate(() => window.__sim.report());
  const tiles = await page.locator('.tile .count').allTextContents();
  const drawers = await page.evaluate(() => window.__sim.machine.drawers.slice(1).map((d) => d.length));
  await page.locator('.tile').nth(2).click();
  await page.screenshot({ path: __dirname + '/shot-sim-end.png', fullPage: true });
  console.log(JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), clicks, report, tilesMatch: tiles.map(Number).join() === drawers.join(), tiles: tiles.join(' '), errors }, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
