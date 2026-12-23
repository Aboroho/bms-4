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
const inputs = await page.$$eval('input, textarea, [role="combobox"], button', (els) =>
  els.map((el) => {
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute('name') ?? el.getAttribute('id') ?? el.getAttribute('placeholder') ?? '';
    const label = (el.textContent ?? '').trim().slice(0, 24);
    return `${tag}[${name}] "${label}"`;
  }));
console.log(inputs.join('\n'));
await browser.close();
