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
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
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
    assert.deepEqual(errors, [], 'An interaction reported browser errors.');
    console.log('Eight gate names and dates, renaming, and reset verified.');
  } finally {
    await browser.close();
  }
}

checkGates().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
