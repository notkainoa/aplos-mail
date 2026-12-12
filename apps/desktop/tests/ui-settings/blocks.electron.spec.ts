import { expect, test, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { repoRoot } from '../../../../tests/e2e/base.config';
import { launchAplos, type AplosApp } from '../../../../tests/e2e/support/electron';

// S5c: Settings → Blocks in the running app, on the demo mailbox (studio.example). Your copy of a default shows Reset,
// an updated original offers Compare with Keep mine / Use the new one, a broken file says why while Home keeps
// working, and history's Undo puts a change back. Needs a build (`npm run build`) and APLOS_E2E_ELECTRON=1.
test.skip(process.env.APLOS_E2E_ELECTRON !== '1', 'set APLOS_E2E_ELECTRON=1 (needs a build)');

const DEFAULTS = join(repoRoot, 'packages', 'engine', 'src', 'blocks', 'defaults');
const ours = (path: string) => readFile(join(DEFAULTS, path), 'utf8');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The same block with one value changed, so it still validates. */
async function editedCopy(path: string, edit: (block: Record<string, unknown>) => void) {
  const block = JSON.parse(await ours(path)) as Record<string, unknown>;
  edit(block);
  return `${JSON.stringify(block, null, 2)}\n`;
}

async function writeBlock(aplos: AplosApp | string, path: string, text: string) {
  const root = typeof aplos === 'string' ? aplos : aplos.dataDir;
  const file = join(root, 'blocks', ...path.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

/**
 * Copies of two defaults made from an older original: the loader reads which original each copy came from once, at
 * start, so the record is written before the app opens. Aplos has since "updated" both originals.
 */
async function seedUpdatedOriginals(dataDir: string) {
  await writeBlock(
    dataDir,
    'sections/updates.json',
    await editedCopy('sections/updates.json', b => {
      b.title = 'Updates for me';
    }),
  );
  await writeBlock(
    dataDir,
    'treatments/bills.json',
    await editedCopy('treatments/bills.json', b => {
      b.facts = ['amount', 'due date'];
    }),
  );
  const older = sha256('an older original\n');
  await writeBlock(
    dataDir,
    '.history/edited-from.json',
    `${JSON.stringify({
      'sections/updates.json': older,
      'treatments/bills.json': older,
    })}\n`,
  );
}

const row = (page: Page, id: string): Locator =>
  page.locator('.ui-setting-row').filter({ has: page.locator(`[id="${id}"]`) });
const tag = (r: Locator) => r.locator('.ui-setting-row__tag');
const button = (r: Locator, text: string) => r.getByRole('button').filter({ hasText: text });

async function openBlocks(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Blocks' }).first().click();
  await expect(page.locator('#set-blocks-section')).toBeVisible();
}

test.setTimeout(120_000);

test('Settings → Blocks: Reset, Compare, a skipped file and history Undo on the demo mailbox', async () => {
  const aplos = await launchAplos({
    env: { APLOS_ONBOARDING_WINDOW: '0' },
    seed: seedUpdatedOriginals,
  });
  try {
    const page = await aplos.app.firstWindow();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    await page.getByRole('button', { name: 'Try demo mail' }).click();
    await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible();
    await openBlocks(page);

    // Edit a default the way an editor or agent would: the row says Edited and offers Reset.
    const needsYou = row(page, 'set-blocks-section-needsYou');
    await expect(tag(needsYou)).toHaveText('Default');
    await writeBlock(
      aplos,
      'sections/needsYou.json',
      await editedCopy('sections/needsYou.json', b => {
        b.match = { job: 'ask', awaitingReply: true };
      }),
    );
    await expect(tag(needsYou)).toHaveText('Edited');
    await button(needsYou, 'Reset').click();
    await expect(tag(needsYou)).toHaveText('Default');
    await expect(button(needsYou, 'Reset')).toHaveCount(0);

    // History keeps the copy Reset removed; Undo last change puts it back.
    await needsYou.getByRole('button', { name: 'History of Needs you' }).click();
    const history = page.getByRole('dialog', { name: 'History of Needs you' });
    await expect(history).toBeVisible();
    await history.getByRole('button').filter({ hasText: 'Undo last change' }).click();
    await expect(history).toHaveCount(0);
    await expect(tag(needsYou)).toHaveText('Edited');

    // An updated original: Keep mine keeps your copy and the notice goes.
    const updates = row(page, 'set-blocks-section-updates');
    await expect(updates).toContainText('Aplos updated the original.');
    await updates.getByRole('button', { name: 'Compare Updates for me' }).click();
    const compareUpdates = page.getByRole('dialog', { name: 'Compare Updates for me' });
    await expect(compareUpdates.locator('.settings-diff')).toContainText('Updates for me');
    await compareUpdates.getByRole('button', { name: 'Keep mine' }).click();
    await expect(compareUpdates).toHaveCount(0);
    await expect(updates.getByRole('button', { name: /^Compare/ })).toHaveCount(0);
    await expect(updates).not.toContainText('Aplos updated the original.');
    await expect(tag(updates)).toHaveText('Edited');

    // Use the new one takes our original.
    const bills = row(page, 'set-blocks-treatment-bills');
    await bills.getByRole('button', { name: 'Compare bills' }).click();
    const compareBills = page.getByRole('dialog', { name: 'Compare bills' });
    await expect(compareBills.locator('.settings-diff')).toContainText('who to pay');
    await compareBills.getByRole('button', { name: 'Use the new one' }).click();
    await expect(compareBills).toHaveCount(0);
    await expect(tag(bills)).toHaveText('Default');

    // A broken file is listed with its plain reason, and Home keeps working.
    await writeBlock(aplos, 'rules/broken.json', '{ "match": ');
    await expect(page.locator('#set-blocks-skipped')).toHaveText('Skipped files');
    await expect(
      page.getByText('Aplos skipped these files. Home keeps working without them.'),
    ).toBeVisible();
    const broken = row(page, 'set-blocks-skipped-rule-broken');
    await expect(broken.locator('.ui-setting-row__label')).toHaveText('rules/broken.json');
    const reason = (await broken.locator('.ui-setting-row__description-text').innerText()).trim();
    expect(reason.length).toBeGreaterThan(0);
    expect(reason).not.toMatch(/SyntaxError|at position|\bstack\b|undefined/);
    test.info().annotations.push({ type: 'skipped reason', description: reason });

    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('button', { name: /^(Home|Inbox)\b/ })
      .click();
    const home = page
      .frameLocator('.panel-host[data-panel="home"] iframe.panel-frame')
      .getByRole('listbox', { name: 'Home' });
    await expect(
      home.getByRole('option', { name: /A quieter home for our project/ }),
    ).toBeVisible();
    expect(failures, 'uncaught page errors').toEqual([]);
    await aplos.assertNoVisibleWindows();
  } finally {
    await aplos.cleanup();
  }
});
