import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: '/tmp/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:3003/login', { waitUntil: 'domcontentloaded' });
await page.fill('#identifier', 'admin@bms.local');
await page.fill('#password', 'Admin@12345');
await page.click('button[type=submit]');
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });

await page.goto('http://127.0.0.1:3003/orders', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
console.log('== ORDERS ==');
console.log((await page.textContent('main')).replace(/\s+/g, ' ').slice(0, 600));

await page.goto('http://127.0.0.1:3003/products', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
const links = await page.$$eval('a', (as) => as.map((a) => a.getAttribute('href')).filter((h) => h && /\/products\/[^/]+$/.test(h)));
console.log('== product links ==', links.slice(0, 3));
if (links[0]) {
  await page.goto(`http://127.0.0.1:3003${links[0]}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  console.log('== PRODUCT DETAIL ==');
  console.log((await page.textContent('main')).replace(/\s+/g, ' ').slice(0, 900));
}

await page.goto('http://127.0.0.1:3003/admin/roles', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
const roleHrefs = await page.$$eval('a', (as) => as.map((a) => a.getAttribute('href')).filter((h) => h && h.includes('/admin/roles')));
console.log('== role hrefs ==', roleHrefs.slice(0, 5));
const buttons = await page.$$eval('main button', (bs) => bs.map((b) => (b.textContent ?? '').trim().slice(0, 20)));
console.log('== role buttons ==', buttons.slice(0, 12));
await browser.close();
