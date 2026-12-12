import { expect, test, type Locator, type Page } from '@playwright/test';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { launchAplos, type AplosApp } from '../../../../tests/e2e/support/electron';

// S2f: the theme on screen. The mail window starts on the theme Settings picked, a switch repaints the core at once,
// light and night both follow, and deleting the theme or breaking it falls back to Paper (a broken one with its reason
// in Settings). Needs a build (`npm run build`) and APLOS_E2E_ELECTRON=1. Made-up themes on the demo mailbox only.
test.skip(process.env.APLOS_E2E_ELECTRON !== '1', 'set APLOS_E2E_ELECTRON=1 (needs a build)');

const HARBOR = {
  light: { '--paper': '#fbfcfd', '--accent': '#1f5f8b', '--selection': '#1f5f8b2e' },
  night: { '--paper': '#1b2129', '--accent': '#7fb6dd', '--selection': '#7fb6dd38' },
};
const ZINC = {
  light: { '--paper': '#fafafa', '--accent': '#3f3f46' },
  night: { '--paper': '#18181b', '--accent': '#d4d4d8' },
};
/** Fails B4's contrast check: the keycap letter is too faint on light. */
const LOW_INK = { light: { '--keycap-ink': '#7a7a7a' }, night: {} };
/** Paper's `--paper` (packages/engine/src/blocks/defaults/themes/paper.json). */
const PAPER = { light: '#ffffff', night: '#242528' };

async function writeTheme(aplos: AplosApp, name: string, theme: unknown) {
  const file = join(aplos.dataDir, 'blocks', 'themes', `${name}.json`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(theme, null, 2)}\n`);
}

const removeTheme = (aplos: AplosApp, name: string) =>
  rm(join(aplos.dataDir, 'blocks', 'themes', `${name}.json`), { force: true });

/** A token as the core's root computes it now. */
const token = (page: Page, name: string) =>
  page.evaluate(n => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

const expectToken = (page: Page, name: string, value: string) =>
  expect.poll(() => token(page, name), { message: `${name} on the core` }).toBe(value);

/** Settings → General → Theme: the scheme `data-theme` carries, which the theme block's colours follow. */
async function setScheme(page: Page, scheme: 'Light' | 'Dark') {
  await page.getByRole('button', { name: 'General' }).first().click();
  await page
    .getByRole('radiogroup', { name: 'Theme' })
    .getByRole('radio', { name: scheme })
    .click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-theme',
    scheme === 'Dark' ? 'dark' : 'light',
  );
}

/** A picture of the state for the PR, kept with the run's results. */
const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

const row = (page: Page, id: string): Locator =>
  page.locator('.ui-setting-row').filter({ has: page.locator(`[id="${id}"]`) });

async function openBlocks(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Blocks' }).first().click();
  await expect(page.locator('#set-blocks-section')).toBeVisible();
}

async function useTheme(page: Page, name: string) {
  const theme = row(page, `set-blocks-theme-${name}`);
  await theme.getByRole('button').filter({ hasText: 'Use this theme' }).click();
  await expect(theme).toContainText('In use');
}

/** The data folder of a closed app, copied for the next launch (Chromium's lock files stay behind). */
const carryOver = (from: string) => (to: string) =>
  cp(from, to, { recursive: true, filter: path => !basename(path).startsWith('Singleton') });

/** Captures pageerror events on already-open and future windows before awaiting `firstWindow()`. */
function collectPageErrors(aplos: AplosApp): string[] {
  const failures: string[] = [];
  const seen = new WeakSet<Page>();
  const attach = (page: Page) => {
    if (seen.has(page)) return;
    seen.add(page);
    page.on('pageerror', error => failures.push(error.message));
  };
  for (const existing of aplos.app.windows()) attach(existing);
  aplos.app.on('window', attach);
  return failures;
}

test.setTimeout(180_000);

test('the theme Settings picks is on screen: start, switch, light and night, delete and broken fall back to Paper', async () => {
  const first = await launchAplos({ env: { APLOS_ONBOARDING_WINDOW: '0' } });
  let second: AplosApp | undefined;
  try {
    const failures = collectPageErrors(first);
    const page = await first.app.firstWindow();
    await page.getByRole('button', { name: 'Try demo mail' }).click();
    await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await setScheme(page, 'Light');
    await writeTheme(first, 'harbor', HARBOR);
    await writeTheme(first, 'zinc', ZINC);
    await openBlocks(page);
    await expect(row(page, 'set-blocks-theme-zinc')).toBeVisible();
    await expectToken(page, '--paper', PAPER.light);

    // Pick Harbor: the core repaints with no restart.
    await useTheme(page, 'harbor');
    await expectToken(page, '--paper', HARBOR.light['--paper']);
    await expectToken(page, '--accent', HARBOR.light['--accent']);
    await expectToken(page, '--selection', HARBOR.light['--selection']);
    await shot(page, 'harbor-light');

    // Switch to Zinc, then follow night and back.
    await useTheme(page, 'zinc');
    await expectToken(page, '--paper', ZINC.light['--paper']);
    await expect.poll(() => token(page, '--selection')).not.toBe(HARBOR.light['--selection']);
    await setScheme(page, 'Dark');
    await expectToken(page, '--paper', ZINC.night['--paper']);
    await expectToken(page, '--accent', ZINC.night['--accent']);
    await shot(page, 'zinc-night');
    await setScheme(page, 'Light');
    await expectToken(page, '--paper', ZINC.light['--paper']);

    // Delete the theme in use: Paper, light and night.
    await removeTheme(first, 'zinc');
    await expectToken(page, '--paper', PAPER.light);
    await setScheme(page, 'Dark');
    await expectToken(page, '--paper', PAPER.night);
    await shot(page, 'deleted-paper-night');
    await setScheme(page, 'Light');
    await openBlocks(page);

    // Break the theme in use: Paper, and Settings says why.
    await useTheme(page, 'harbor');
    await expectToken(page, '--paper', HARBOR.light['--paper']);
    await writeTheme(first, 'harbor', LOW_INK);
    await expectToken(page, '--paper', PAPER.light);
    const broken = row(page, 'set-blocks-skipped-theme-harbor');
    await expect(broken).toContainText('Using Paper');
    await expect(broken.locator('.ui-setting-row__description-text')).toContainText('contrast');
    await broken.scrollIntoViewIfNeeded();
    await shot(page, 'broken-paper-light');

    // Mend it, and the next start opens on Harbor before anything else is touched.
    await writeTheme(first, 'harbor', HARBOR);
    await expectToken(page, '--paper', HARBOR.light['--paper']);
    expect(failures, 'uncaught page errors').toEqual([]);
    await first.assertNoVisibleWindows();
    await first.app.close();

    second = await launchAplos({
      env: { APLOS_ONBOARDING_WINDOW: '0' },
      seed: carryOver(first.dataDir),
    });
    const restartedFailures = collectPageErrors(second);
    const restarted = await second.app.firstWindow();
    await expect(restarted.locator('html')).toHaveAttribute('data-theme', 'light');
    await expectToken(restarted, '--paper', HARBOR.light['--paper']);
    await expectToken(restarted, '--accent', HARBOR.light['--accent']);
    await shot(restarted, 'restart-harbor-light');
    expect(restartedFailures, 'uncaught page errors after restart').toEqual([]);
    await second.assertNoVisibleWindows();
  } finally {
    await second?.cleanup();
    await first.cleanup();
  }
});
