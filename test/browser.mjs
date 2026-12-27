import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['cli.mjs', 'demo']);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 900 },
    acceptDownloads: true,
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.url().startsWith('http')) errors.push(r.url());
  });
  await page.goto(pathToFileURL('out/report.html').href);
  const value = (id) => page.locator('#' + id).innerText();
  const screenshot = (name) => page.screenshot({ path: 'out/' + name + '.png', fullPage: true });
  const fit = async () =>
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [
            ...document.querySelectorAll(
              '.node, #graph, .card, .titlebar, .nav, #facts, #reads, .tabs',
            ),
          ].every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
    );
  assert.equal(await value('verdict'), 'HOLD');
  assert.equal(await value('network'), 'Stellar Testnet / Saved run');
  await screenshot('cutover');
  for (const w of [
    1600, 1200, 1024, 901, 900, 899, 800, 746, 745, 744, 650, 480, 393, 390, 375, 360, 320, 375,
    745, 746, 901, 1360,
  ]) {
    await page.setViewportSize({ width: w, height: 850 });
    await fit();
    if ([746, 745, 375, 320].includes(w)) await screenshot('width-' + w);
  }
  for (const width of [1380, 390]) {
    await page.setViewportSize({ width, height: 840 });
    for (const [plan, status] of [
      ['before', 'PASS'],
      ['candidate', 'HOLD'],
      ['fixed', 'PASS'],
    ]) {
      await page.locator('[data-case="' + plan + '"]').click();
      assert.equal(await value('verdict'), status);
      await fit();
      await screenshot(plan + width);
      for (const name of ['quotes', 'router', 'checkout', 'receipts']) {
        await page.locator('[data-name="' + name + '"]').click();
        await fit();
        assert.match((await value('selected')).toLowerCase(), new RegExp(name));
        if (name === 'receipts' && plan === 'candidate')
          assert.equal(await value('status'), 'Blocked');
      }
      await page.locator('#probe').click();
      assert.match(await value('reads'), /7/);
    }
    for (const fault of ['timeout', 'archived', 'expiring', '']) {
      await page.selectOption('#fault', fault);
      assert.equal(await value('verdict'), fault ? 'HOLD' : 'PASS');
      await fit();
      if (fault) await screenshot(fault + width);
    }
    await page.locator('summary').click();
    await fit();
    const log = JSON.parse(fs.readFileSync('examples/testnet/deployments.json', 'utf8'));
    const urls = await page.locator('#logs a').evaluateAll((links) => links.map((a) => a.href));
    assert.equal(urls.length, 11);
    assert.deepEqual(urls, log.transactions.map((t) =>
      'https://horizon-testnet.stellar.org/transactions/' + t.tx));
    await screenshot('transactions' + width);
    await page.locator('summary').click();
    const saving = page.waitForEvent('download');
    await page.locator('#export').click();
    const file = await saving;
    const obj = JSON.parse(fs.readFileSync(await file.path()));
    assert.ok(obj.decision.ok);
    assert.equal(obj.scenario, 'fixed');
  }
  assert.deepEqual(errors, []);
  console.log(
    'Offline report passed at 320 to 1600 px, three plans, five inspectors, three fault replays and JSON export.',
  );
} finally {
  await browser.close();
}
