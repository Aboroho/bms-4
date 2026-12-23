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
// open the Customer step and read its current validation
const stepBtn = await page.$('button:has-text("Customer")');
await stepBtn.click();
await page.waitForTimeout(800);
await page.fill('#customerPhone', '01712345678');
await page.waitForTimeout(1500);
console.log('after phone:', (await page.textContent('main')).replace(/\s+/g,' ').match(/Customer.{0,320}/)?.[0]);
await page.fill('#customerName', 'Demo Buyer');
await page.waitForTimeout(1500);
const text = (await page.textContent('main')).replace(/\s+/g,' ');
console.log('after name:', text.match(/Customer.{0,380}/)?.[0]);
// look for suggestion/combobox popups
const pops = await page.$$eval('[role="listbox"] [role="option"], [role="dialog"]', (els) => els.map((e) => (e.textContent ?? '').trim().slice(0, 60)));
console.log('popups:', pops.slice(0, 8));
await browser.close();
