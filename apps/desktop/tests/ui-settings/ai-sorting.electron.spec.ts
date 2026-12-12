import { expect, test } from '@playwright/test';
import { launchAplos } from '../../../../tests/e2e/support/electron';

// S5d (RETHINK.md Part 1 item 10): Settings → AI has a Sorting row beside Ask, Summaries, Drafts and Plans, on Groq
// by default. Demo mailbox (studio.example). Needs a build (`npm run build`) and APLOS_E2E_ELECTRON=1.
test.skip(process.env.APLOS_E2E_ELECTRON !== '1', 'set APLOS_E2E_ELECTRON=1 (needs a build)');

test.setTimeout(120_000);

test('Settings → AI: Sorting sits after Summaries, on Groq, and a new model sticks', async () => {
  const aplos = await launchAplos({ env: { APLOS_ONBOARDING_WINDOW: '0' } });
  try {
    const page = await aplos.app.firstWindow();
    const failures: string[] = [];
    page.on('pageerror', error => failures.push(error.message));
    await page.getByRole('button', { name: 'Try demo mail' }).click();
    await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('button', { name: 'AI', exact: true }).first().click();

    const features = page.getByRole('region', { name: 'Features' });
    const provider = features.getByRole('combobox', { name: 'Sorting provider' });
    const model = features.getByRole('combobox', { name: 'Sorting model' });
    await expect(provider).toHaveValue('groq');
    await expect(model).toHaveValue('openai/gpt-oss-20b');
    const order = await features
      .getByRole('combobox', { name: / provider$/ })
      .evaluateAll(list => list.map(el => el.getAttribute('aria-label')));
    expect(order.slice(0, 5)).toEqual([
      'Ask provider',
      'Summaries provider',
      'Sorting provider',
      'Drafts provider',
      'Plans provider',
    ]);
    await page.screenshot({ path: test.info().outputPath('settings-ai-sorting.png') });

    await model.selectOption('openai/gpt-oss-120b');
    await expect(model).toHaveValue('openai/gpt-oss-120b');
    await page.getByRole('button', { name: 'Keyboard' }).first().click();
    await page.getByRole('button', { name: 'AI', exact: true }).first().click();
    await expect(features.getByRole('combobox', { name: 'Sorting model' })).toHaveValue(
      'openai/gpt-oss-120b',
    );

    expect(failures).toEqual([]);
    await aplos.assertNoVisibleWindows();
  } finally {
    await aplos.cleanup();
  }
});
