import { expect, test, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchAplos, type AplosApp } from '../../../../tests/e2e/support/electron';

// S1d: a code panel a coding agent wrote asks first, opens from the sidebar and ⌘K, and closes when revoked.
// Needs a build (`npm run build`) and APLOS_E2E_ELECTRON=1; launchAplos refuses to run otherwise. Made-up panel only.
test.skip(process.env.APLOS_E2E_ELECTRON !== '1', 'set APLOS_E2E_ELECTRON=1 (needs a build)');

const NAME = 'test-board';
const TITLE = 'Test board';
const MANIFEST = {
  name: NAME,
  title: TITLE,
  mail: 'all',
  depth: 'record',
  commands: [{ id: 'refresh', label: 'Refresh test board' }],
  irreversible: [],
};
const PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>${TITLE}</title></head>
  <body><p>Test board is up.</p></body>
</html>
`;

/** Writes the panel into the data folder the way a coding agent would: the page, then its manifest. */
async function installPanel(aplos: AplosApp): Promise<string> {
  const folder = join(aplos.dataDir, 'panels', NAME);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'index.html'), PAGE);
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(MANIFEST));
  return folder;
}

const PANEL_FRAME = `.panel-host[data-panel="${NAME}"] iframe.panel-frame`;
const panelFrame = (page: Page) => page.locator(PANEL_FRAME);
const panelEntry = (page: Page) =>
  page.getByRole('navigation', { name: 'Panels' }).getByRole('button', { name: TITLE });

async function addPanel(page: Page) {
  const sheet = page.getByRole('dialog', { name: `Add ${TITLE}?` });
  await expect(sheet).toBeVisible();
  await expect(panelFrame(page)).toHaveCount(0);
  await expect(panelEntry(page)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Add panel' }).click();
  await expect(sheet).toHaveCount(0);
}

async function expectPanelOpen(page: Page) {
  await expect(panelFrame(page)).toHaveAttribute('src', `aplos-panel://${NAME}/index.html`);
  await expect(page.frameLocator(PANEL_FRAME).getByText('Test board is up.')).toBeVisible();
}

test('an installed panel asks first, opens from the sidebar and ⌘K, and closes when revoked', async () => {
  const aplos = await launchAplos({ env: { APLOS_ONBOARDING_WINDOW: '0' } });
  try {
    const page = await aplos.app.firstWindow();
    await expect(page.locator('#root > *')).toBeAttached();
    await installPanel(aplos);
    await addPanel(page);

    await panelEntry(page).click();
    await expectPanelOpen(page);

    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('button', { name: /^(Home|Inbox)\b/ })
      .click();
    await expect(panelFrame(page)).toHaveCount(0);
    await page.keyboard.press('Meta+k');
    await page
      .getByRole('dialog', { name: 'Commands' })
      .getByRole('combobox', { name: 'Command' })
      .fill('Refresh test board');
    await page.keyboard.press('Enter');
    await expectPanelOpen(page);

    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('button', { name: 'Blocks' }).first().click();
    await page.getByRole('button', { name: `Revoke ${TITLE}` }).click();
    await expect(panelEntry(page)).toHaveCount(0);
    await expect(panelFrame(page)).toHaveCount(0);
  } finally {
    await aplos.cleanup();
  }
});

test('a panel showing in the pane closes when its folder goes away', async () => {
  const aplos = await launchAplos({ env: { APLOS_ONBOARDING_WINDOW: '0' } });
  try {
    const page = await aplos.app.firstWindow();
    await expect(page.locator('#root > *')).toBeAttached();
    const folder = await installPanel(aplos);
    await addPanel(page);
    await panelEntry(page).click();
    await expectPanelOpen(page);
    await rm(folder, { recursive: true, force: true });
    await expect(panelFrame(page)).toHaveCount(0);
    await expect(panelEntry(page)).toHaveCount(0);
  } finally {
    await aplos.cleanup();
  }
});

test('the minimised sidebar lists an installed panel and opens it', async () => {
  const aplos = await launchAplos({ env: { APLOS_ONBOARDING_WINDOW: '0' } });
  try {
    const page = await aplos.app.firstWindow();
    await expect(page.locator('#root > *')).toBeAttached();
    await installPanel(aplos);
    await addPanel(page);
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('switch', { name: 'Minimized sidebar' }).click();
    await page.getByRole('button', { name: 'Menu' }).click();
    await page
      .getByRole('menu', { name: 'Places' })
      .getByRole('menuitemradio', { name: TITLE })
      .click();
    await expectPanelOpen(page);
  } finally {
    await aplos.cleanup();
  }
});
