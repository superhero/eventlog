import { expect, test, type Page } from '@playwright/test';

// The main flows of the browser part. They run in order on one database (setup.ts).
const url = (path: string): string => `${process.env.PORTAL_URL}${path}`;

// A full-page image of each screen, for a review of the layout by eye.
const shot = (page: Page, name: string): Promise<Buffer> => page.screenshot({ path: `build/portal-test-results/screens/${name}.png`, fullPage: true });

async function signIn(page: Page, login: string): Promise<void>
{
  await page.goto(url('/'));
  await page.getByLabel('Login', { exact: true }).fill(login);
  await page.getByLabel('Password', { exact: true }).fill('qa-only');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('a wrong password shows that the sign-in failed', async ({ page }) =>
{
  await page.goto(url('/'));
  await page.getByLabel('Login', { exact: true }).fill('portal_operator');
  await page.getByLabel('Password', { exact: true }).fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('the sign-in failed');
  await shot(page, 'sign-in');
});

test('the operator signs in, and the menu shows the screens of the roles', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await expect(page).toHaveURL(/\/overview$/u);
  const menu = page.getByRole('navigation', { name: 'Menu' });
  await expect(menu.locator('.label')).toHaveText(['Overview', 'Aggregates', 'Consumers', 'Dead letters', 'Projections']);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview');
  await expect(page.getByRole('img', { name: 'Events for each aggregate, each day, last 7 days' })).toBeVisible();
  await page.waitForTimeout(500);
  await shot(page, 'overview');
});

test('the operator registers a contract, and opens its schema and its roots', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('link', { name: 'Aggregates' }).click();
  await page.getByText('Register contract').click();
  await page.getByRole('combobox', { name: 'Aggregate', exact: true }).fill('order');
  await page.getByRole('combobox', { name: 'Event', exact: true }).fill('placed');
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('json-schema');
  await page.getByRole('textbox', { name: 'Schema', exact: true }).fill('{"type": "object", "properties": {"total": {"type": "number"}}}');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('summary', { hasText: 'order' })).toBeVisible();
  await page.locator('summary', { hasText: 'order' }).click();
  await page.locator('summary', { hasText: 'placed' }).click();
  await expect(page.getByRole('tab', { name: /1\.0/u })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Schema' })).toContainText('"properties"');
  await page.locator('summary', { hasText: 'parcel' }).click();
  await expect(page.getByText('1–3', { exact: true })).toBeVisible();
  await shot(page, 'aggregates');
});

test('a root opens its timeline with the event body', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('link', { name: 'Aggregates' }).click();
  await page.locator('summary', { hasText: 'parcel' }).click();
  await page.getByRole('link', { name: /P-2/u }).click();
  await expect(page).toHaveURL(/\/timeline\?aggregate=parcel&root=P-2$/u);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Timeline');
  await page.locator('summary', { hasText: 'shipped' }).click();
  await expect(page.getByRole('region', { name: 'Event body' })).toContainText('"carrier"');
  await shot(page, 'timeline');
});

test('the operator registers a paced subscription', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('link', { name: 'Consumers' }).click();
  await page.getByText('Register subscription').click();
  await page.getByRole('combobox', { name: 'Consumer group', exact: true }).fill('shipping');
  await page.getByRole('combobox', { name: 'Aggregate', exact: true }).fill('parcel');
  await page.getByRole('combobox', { name: 'Event', exact: true }).fill('*');
  await page.getByRole('combobox', { name: 'Version', exact: true }).fill('*');
  await page.getByRole('combobox', { name: 'Pace', exact: true }).selectOption('limited');
  await page.getByRole('spinbutton', { name: 'Limit', exact: true }).fill('50');
  await page.getByRole('spinbutton', { name: 'Seconds', exact: true }).fill('10');
  await page.getByRole('button', { name: 'Save' }).click();
  const group = page.locator('details', { has: page.locator('summary', { hasText: 'shipping' }) }).first();
  await expect(group.locator('summary').first()).toContainText('paced');
  await group.locator('summary').first().click();
  await expect(group.getByText('50 events / 10 s')).toBeVisible();
  // The subscription shows its recovery mode and limit, the defaults here (RFC 0057).
  await expect(group.getByText('ACK_RECOVERY / 3')).toBeVisible();
  await shot(page, 'consumers');
});

test('a column title of the dead letters toggles the sort direction', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('link', { name: 'Dead letters' }).click();
  const sort = page.getByRole('button', { name: /^Sort by aggregate/u });
  await sort.click();
  await expect(sort).toHaveAccessibleName('Sort by aggregate, ascending');
  await sort.click();
  await expect(sort).toHaveAccessibleName('Sort by aggregate, descending');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await shot(page, 'dead-letters');
});

test('an unconfirmed dead letter shows no Confirmed step', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('link', { name: 'Dead letters' }).click();
  // The root in the row is a link, so the click is on the icon at the end.
  await page.locator('summary', { hasText: 'refunds' }).locator('.chev').click();
  await expect(page.locator('.tl b')).toHaveText(['Published', 'Assigned', 'DLQ']);
});

test('a projection shows its columns, keys and triggers', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('link', { name: 'Projections' }).click();
  await page.locator('summary', { hasText: /^table_viewconsumer_groups/u }).click();
  await expect(page.getByRole('cell', { name: 'consumer_group_name' }).first()).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Primary key' })).toBeVisible();
  await expect(page.getByText('on_consumer_group_subscription_registered')).toBeVisible();
  await shot(page, 'projections');
});

test('the administrator creates a login with a generated password', async ({ page, context }) =>
{
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page, 'portal_admin');
  await expect(page).toHaveURL(/\/logins$/u);
  await expect(page.getByRole('navigation', { name: 'Menu' }).locator('.label')).toHaveText(['Logins']);
  await page.getByText('Create login').click();
  await page.getByLabel('Login', { exact: true }).fill('browser_clerk');
  const password = page.getByLabel('Password', { exact: true });
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveValue(/^[A-Za-z0-9_-]{64}$/u);
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.locator('label.sw', { hasText: 'reader_log' }).locator('input').check();
  await page.getByRole('button', { name: 'Save' }).click();
  const row = page.locator('summary', { hasText: 'browser_clerk' });
  await expect(row).toContainText('reader_log');
  await shot(page, 'logins');
  await page.getByRole('banner').getByText('portal_admin').click();
  await page.getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Profile');
  await shot(page, 'profile');
});

test('sign-out returns to the sign-in', async ({ page }) =>
{
  await signIn(page, 'portal_operator');
  await page.getByRole('banner').getByText('portal_operator').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.goto(url('/overview'));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
