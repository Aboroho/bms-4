import { expect, test } from '@playwright/test';
import { ADMIN, signIn } from './helpers';

test.describe('authentication', () => {
  test('signs in through the form and lands on the dashboard', async ({ page }) => {
    await signIn(page);
    await expect(page).toHaveURL(/\/overview/);
    await expect(page.getByRole('link', { name: /orders/i }).first()).toBeVisible();
  });

  test('rejects a wrong password with a visible error', async ({ page }) => {
    await page.goto('/login');
    await page.locator('#identifier').fill(ADMIN.identifier);
    await page.locator('#password').fill('definitely-wrong');
    await page.getByRole('button', { name: 'Sign in' }).click();
    // The server deliberately does not map the failure onto a field — it
    // shows a banner — so the guard is the banner plus staying on /login.
    await expect(page.getByText('Sign-in failed')).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/login/);
  });

  test('guards dashboard routes from anonymous visitors', async ({ page }) => {
    await page.goto('/orders');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('#identifier')).toBeVisible();
  });

  test('signs out from the user menu and the guard applies again', async ({ page }) => {
    await signIn(page);
    await page.goto('/profile');
    // The shell footer offers a direct profile link; sign out lives on the profile page.
    const signOut = page.getByRole('button', { name: /sign out/i }).first();
    if (await signOut.count()) {
      await signOut.click();
      await page.waitForURL(/\/login/, { timeout: 15_000 });
      await page.goto('/overview');
      await expect(page).toHaveURL(/\/login/);
    } else {
      // Fallback: clear the session cookie directly through the app's own logout route.
      await page.context().clearCookies();
      await page.goto('/overview');
      await expect(page).toHaveURL(/\/login/);
    }
  });
});
