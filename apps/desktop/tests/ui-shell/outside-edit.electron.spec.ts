import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchAplos } from '../../../../tests/e2e/support/electron';

// S5d (RETHINK.md Part 3 item 27): a block file changed outside Aplos (an editor, Finder, a coding agent) shows one
// plain line with Undo, and Undo puts the file back from the loader's history. Demo mailbox (studio.example). Needs
// a build (`npm run build`) and APLOS_E2E_ELECTRON=1.
test.skip(process.env.APLOS_E2E_ELECTRON !== '1', 'set APLOS_E2E_ELECTRON=1 (needs a build)');

const SOCCER = '{ "title": "Soccer", "match": { "sender": "coach@club.example" } }\n';

test.setTimeout(120_000);

test('a section added outside Aplos shows "New section Soccer." with Undo, and Undo removes it', async () => {
  const aplos = await launchAplos({ env: { APLOS_ONBOARDING_WINDOW: '0' } });
  try {
    const page = await aplos.app.firstWindow();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    await page.getByRole('button', { name: 'Try demo mail' }).click();
    const home = page
      .frameLocator('.panel-host[data-panel="home"] iframe.panel-frame')
      .getByRole('listbox', { name: 'Home' });
    await expect(
      home.getByRole('option', { name: /A quieter home for our project/ }).first(),
    ).toBeVisible();

    const file = join(aplos.dataDir, 'blocks', 'sections', 'Soccer.json');
    await mkdir(join(aplos.dataDir, 'blocks', 'sections'), { recursive: true });
    await writeFile(file, SOCCER);
    const line = page.locator('.ui-toast').filter({ hasText: 'New section Soccer.' });
    await expect(line).toBeVisible();
    await line.getByRole('button', { name: /Undo/ }).hover({ trial: true });
    await page.screenshot({ path: test.info().outputPath('outside-edit-line.png') });

    await line.getByRole('button', { name: /Undo/ }).click();
    await expect(line).toHaveCount(0);
    await expect.poll(() => existsSync(file)).toBe(false);
    await expect(page.locator('.ui-toast').filter({ hasText: 'Soccer' })).toHaveCount(0);

    expect(failures).toEqual([]);
    await aplos.assertNoVisibleWindows();
  } finally {
    await aplos.cleanup();
  }
});
