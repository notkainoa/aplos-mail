import { expect, test } from '@playwright/test';

// S9: the default sidebar (RETHINK Part 2) in the browser preview's built-in demo data. Search, Home, Later and the
// three record views sit on top, Calendar is gone, each record view opens its own list, Search opens the search
// screen, and the pane header offers Ask (the sidebar agent) with no Today.
test('the default sidebar has the record views, opens real Search and docks the agent without Today', async ({
  page,
}) => {
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.goto('/');

  const places = page.getByRole('navigation', { name: 'Places' });
  await expect(places).toBeVisible();
  const names = [
    'Search',
    'Home',
    'Later',
    'Newsletters',
    'Receipts and records',
    'Everything else',
  ];
  for (const name of names) {
    await expect(places.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: /^Calendar/ })).toHaveCount(0);
  const mail = page.getByRole('navigation', { name: 'Mail' });
  await expect(mail.getByRole('button', { name: /^Done/ })).toBeVisible();

  for (const name of ['Newsletters', 'Receipts and records', 'Everything else']) {
    await places.getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await expect(places.getByRole('button', { name: new RegExp(`^${name}`) })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByText(/isn’t in this build yet/)).toHaveCount(0);
  }

  await places.getByRole('button', { name: /^Search/ }).click();
  await expect(page.getByRole('combobox', { name: 'Search mail' })).toBeVisible();
  await expect(page.getByText(/isn’t in this build yet/)).toHaveCount(0);

  await expect(page.getByRole('button', { name: /^Today/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Ask/ }).first().click();
  const dock = page
    .getByRole('region', { name: 'Ask' })
    .or(page.locator('.ui-pane[data-kind="dock"]'));
  await expect(dock.first()).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Today' })).toHaveCount(0);
  expect(failures, 'uncaught page errors').toEqual([]);
});
