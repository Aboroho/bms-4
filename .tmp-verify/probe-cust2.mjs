import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: '/tmp/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:3003/login', { waitUntil: 'domcontentloaded' });
await page.fill('#identifier', 'admin@bms.local');
await page.fill('#password', 'Admin@12345');
await page.click('button[type=submit]');
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
await page.goto('http://127.0.0.1:3003/orders/new', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
await page.fill('#customerPhone', '01712345678');
await page.waitForTimeout(1200);
await page.fill('#customerName', 'Demo Buyer');
await page.waitForTimeout(1200);
// try to click the "Customer has no phone?" toggle? no. Look for alerts/errors
const alerts = await page.$$eval('[role="alert"], [role="status"], .text-destructive, [data-invalid="true"]', (els) =>
  els.map((e) => `${e.tagName}:${(e.textContent ?? '').trim().slice(0, 80)}`));
console.log('alerts:', alerts.slice(0, 12));
// click Create to trigger validation, then dump error region
await page.click('button:has-text("Create order")');
await page.waitForTimeout(2500);
const alerts2 = await page.$$eval('[role="alert"], [role="status"], .text-destructive', (els) =>
  els.map((e) => `${e.tagName}:${(e.textContent ?? '').trim().slice(0, 100)}`));
console.log('after create alerts:', alerts2.slice(0, 12));
const fixBadges = await page.$$eval('main *', (els) => els.filter((e) => e.children.length === 0 && (e.textContent ?? '').trim() === 'Fix').length);
console.log('Fix badges:', fixBadges);
const sectionText = await page.evaluate(() => {
  const label = [...document.querySelectorAll('main *')].find((e) => e.children.length === 0 && /Who receives it/.test(e.textContent ?? ''));
  if (!label) return 'NO SECTION';
  // walk up to the section container
  let node = label;
  for (let i = 0; i < 4 && node.parentElement; i += 1) node = node.parentElement;
  return node.textContent.replace(/\s+/g, ' ').slice(0, 600);
});
console.log('customer section:', sectionText);
await browser.close();
