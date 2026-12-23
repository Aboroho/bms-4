import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: '/tmp/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:3003/login', { waitUntil: 'domcontentloaded' });
await page.fill('#identifier', 'admin@bms.local');
await page.fill('#password', 'Admin@12345');
await page.click('button[type=submit]');
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
await page.goto('http://127.0.0.1:3003/orders/new', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
await page.fill('#customerPhone', '01712345678');
await page.fill('#customerName', 'Demo Buyer');
await page.click('button:has-text("Add products")');
await page.waitForTimeout(1500);
const dialog = await page.evaluate(() => {
  const el = document.querySelector('[role="dialog"]') ?? document.body;
  return el.textContent.replace(/\s+/g, ' ').slice(0, 800);
});
console.log('DIALOG:', dialog);
const opts = await page.$$eval('[role="dialog"] button, [role="dialog"] [role="option"], [role="dialog"] li', (els) =>
  els.map((el) => (el.textContent ?? '').trim().slice(0, 40)).filter(Boolean));
console.log('OPTIONS:', opts.slice(0, 15));
await browser.close();
