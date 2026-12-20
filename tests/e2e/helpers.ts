import type { Page } from '@playwright/test';

export const ADMIN = { identifier: 'admin@bms.local', password: 'Admin@12345' };
export const STAFF = { identifier: 'staff@bms.local', password: 'Staff@12345' };

/** Signs in through the real login form and waits for the dashboard shell. */
export async function signIn(page: Page, user = ADMIN) {
  await page.goto('/login');
  await page.locator('#identifier').fill(user.identifier);
  await page.locator('#password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(overview|profile)/, { timeout: 30_000 });
}

/** True when the document scrolls horizontally at the current viewport. */
export async function overflowsHorizontally(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
}
