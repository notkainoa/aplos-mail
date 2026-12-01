#!/usr/bin/env node
// Headless captures of the Settings → Blocks preview gallery, every state in light and dark at 1440 × 900.
// It starts nothing: run the renderer's Vite server first, from apps/desktop:
//   APLOS_VITE_PORT=5285 npx vite
// then:
//   node src/renderer/screens/settings/blocks/preview/shoot.mjs [outDir] [--base http://127.0.0.1:5285]
// Fails on a page error, more than one visible filled button, text under 11 px or a row under 40 px.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const at = args.indexOf('--base');
const base = at >= 0 ? args.splice(at, 2)[1] : 'http://127.0.0.1:5285';
const out = args[0] ?? '/tmp/uiset-shots/blocks';
const GALLERY = `${base}/src/renderer/screens/settings/blocks/preview/index.html`;
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true });
const index = await browser.newPage();
await index.goto(GALLERY);
await index.waitForFunction(() => Array.isArray(window.__blockStates));
const names = await index.evaluate(() => window.__blockStates);
await index.close();

const audit = () => {
  const found = [];
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const filled = [...document.querySelectorAll('[data-variant="filled"]')].filter(visible);
  if (filled.length > 1) found.push(`${filled.length} filled buttons`);
  for (const el of document.querySelectorAll('body *')) {
    if (
      !el.childNodes.length ||
      ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
    )
      continue;
    if (visible(el) && parseFloat(getComputedStyle(el).fontSize) < 11)
      found.push(`text under 11 px: ${el.textContent.slice(0, 30)}`);
  }
  for (const row of document.querySelectorAll('.ui-setting-row__main')) {
    if (visible(row) && row.getBoundingClientRect().height < 39.5) found.push('row under 40 px');
  }
  return found;
};

let issues = 0;
for (const theme of ['light', 'dark']) {
  for (const name of names) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(`page error: ${e.message}`));
    page.on('console', m => m.type() === 'error' && errors.push(`console error: ${m.text()}`));
    await page.goto(`${GALLERY}?state=${encodeURIComponent(name)}&theme=${theme}`);
    await page.waitForFunction(() => document.documentElement.dataset.previewReady === 'true');
    await page.waitForTimeout(300);
    const found = [...errors, ...(await page.evaluate(audit))];
    const file = path.join(out, `${name}-${theme}.png`);
    await page.screenshot({ path: file });
    console.log(
      `${found.length ? 'FAIL' : 'ok  '} ${file}${found.length ? `\n  ${found.join('\n  ')}` : ''}`,
    );
    issues += found.length;
    await context.close();
  }
}
await browser.close();
process.exit(issues ? 1 : 0);
