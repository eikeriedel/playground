const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const expectedNames = [
  'Discovery abgeschlossen',
  'Konzeption abgeschlossen',
  'Spec veröffentlicht',
  'Entwicklung abgeschlossen',
  'Produktzulassung abgeschlossen',
  'Inbetriebnahme abgeschlossen',
  'Hypercare abgeschlossen',
  'Rollout abgeschlossen',
];

async function checkGates() {
  const html = readFileSync(process.argv[2] ?? resolve(__dirname, '../../index.html'), 'utf8')
    .replace(/\r\n?/g, '\n');
  const script = html.match(/<script>([\s\S]*?)<\/script>/i);
  assert(script, 'The inline application script is missing.');
  const hash = createHash('sha256').update(script[1]).digest('base64');
  assert.match(html, /http-equiv="Content-Security-Policy"/i);
  assert(html.includes(`script-src 'sha256-${hash}'`),
    `The CSP hash is out of date. Set script-src to 'sha256-${hash}'.`);

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
    });

    const url = 'https://quality-gates.test/';
    await page.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await page.goto(url);

    const titles = page.locator('.completion .title');
    const names = page.locator('.phase input.name');
    const dates = page.locator('.completion .end');
    assert.deepEqual(errors, [], 'The page reported browser errors.');
    assert.deepEqual(await titles.allTextContents(), expectedNames);
    assert.deepEqual(await names.evaluateAll(inputs => inputs.map(input => input.value)), expectedNames);
    assert.equal(await dates.count(), expectedNames.length);
    for (const date of await dates.all()) {
      assert(await date.isVisible(), 'A gate date is hidden.');
      assert.match(await date.textContent(), /^\d{2}\.\d{2}\.\d{4}$/);
    }

    await names.first().fill('Testname', { timeout: 5000 });
    assert.equal(await titles.first().textContent(), 'Testname');
    await page.locator('#resetAll').click({ timeout: 5000 });
    assert.deepEqual(await titles.allTextContents(), expectedNames);
    const saveComparison = page.locator('#saveComparison');
    const comparison = page.locator('#comparison-results');
    const comparisonRows = page.locator('#comparison-dates tr');
    const total = page.locator('#comparison-total tr');
    const firstGate = comparisonRows.nth(1);
    const firstDuration = page.locator('#m0');

    assert.equal(await comparison.isVisible(), false);
    await page.locator('#start').evaluate(input => {
      input.value = '2027-01-15';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await saveComparison.click({ timeout: 5000 });
    assert(await comparison.isVisible());
    assert.equal(await comparisonRows.count(), expectedNames.length + 1);
    const firstSegment = page.locator('#timeline span').first();
    const originalSegmentDays = await firstSegment.evaluate(segment => Number(segment.style.flexGrow));
    const originalEnd = await total.locator('time').first().getAttribute('datetime');
    const originalFirstGate = await firstGate.locator('time').first().getAttribute('datetime');
    assert.equal(await total.locator('td').last().textContent(), 'unverändert');

    const firstEnd = new Date(originalFirstGate + 'T00:00:00Z');
    firstEnd.setUTCDate(firstEnd.getUTCDate() + 32);
    const fixedDate = firstEnd.toISOString().slice(0, 10);
    await page.locator('#e0').evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, fixedDate);
    await names.first().fill('Gespeichertes Gate', { timeout: 5000 });
    assert.equal(await firstGate.locator('td').last().textContent(), '32 Tage später');
    assert.equal(await firstSegment.evaluate(segment => Number(segment.style.flexGrow)), originalSegmentDays + 32);
    assert(await firstSegment.evaluate(segment => segment.classList.contains('fixed')));

    assert.match(await comparisonRows.nth(2).locator('td').last().textContent(), /später$/);
    assert.match(await total.locator('td').last().textContent(), /später$/);

    await firstDuration.fill('', { timeout: 5000 });
    assert.equal(await total.locator('td').last().textContent(), 'nicht berechenbar');
    assert.equal(await total.locator('time').first().getAttribute('datetime'), originalEnd);
    assert(await saveComparison.isDisabled());
    await firstDuration.fill('7', { timeout: 5000 });

    await page.reload();
    assert.equal(await page.locator('#start').inputValue(), '2027-01-15');
    assert.equal(await names.first().inputValue(), 'Gespeichertes Gate');
    assert.equal(await firstDuration.inputValue(), '7');
    assert.equal(await page.locator('#e0').inputValue(), fixedDate);
    assert.equal(await total.locator('time').first().getAttribute('datetime'), originalEnd);
    assert.equal(await firstGate.locator('td').last().textContent(), '32 Tage später');

    await saveComparison.click({ timeout: 5000 });
    assert.equal(await total.locator('td').last().textContent(), 'unverändert');
    assert.equal(await firstGate.locator('td').last().textContent(), 'unverändert');
    const otherTab = await context.newPage();
    await otherTab.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await otherTab.goto(url);
    await names.first().fill('Änderung im ersten Tab');
    await otherTab.waitForFunction(() => document.querySelector('.phase input.name').value === 'Änderung im ersten Tab');
    await otherTab.locator('#m1').fill('8');
    await page.waitForFunction(() => document.querySelector('#m1').value === '8');
    await page.reload();
    assert.equal(await names.first().inputValue(), 'Änderung im ersten Tab');
    assert(await comparison.isVisible());

    await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', {
      error: new SyntaxError("Unexpected token '{'"),
    })));
    assert.equal(await page.locator('#runtime-error').isVisible(), false);
    assert(await comparison.isVisible());
    assert.deepEqual(errors, [], 'An interaction reported browser errors.');

    await page.evaluate(() => {
      document.querySelector('#comparison-dates').replaceChildren = () => {
        throw new Error('Simulated planning failure');
      };
      document.querySelector('#start').dispatchEvent(new Event('change'));
    });
    assert(await page.locator('#runtime-error').isVisible());
    assert.equal(await comparison.isVisible(), false);
    assert(errors.some(error => error.includes('Simulated planning failure')));
    console.log('Gate rendering, comparison, timeline, tab synchronization, and error handling verified.');
  } finally {
    await browser.close();
  }
}

checkGates().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
