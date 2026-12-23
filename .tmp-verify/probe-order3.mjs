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
await page.fill('#customerName', 'Demo Buyer');
await page.click('button:has-text("Add products")');
await page.waitForTimeout(1200);
await page.click('[role="dialog"] >> text=Classic Canvas Casual Shoe');
await page.waitForTimeout(1000);
// find Add button(s) inside dialog
const adds = await page.$$eval('[role="dialog"] button', (bs) => bs.map((b) => (b.textContent ?? '').trim()).filter((t) => t));
console.log('dialog buttons:', adds.slice(0, 20));
const addBtn = await page.$('[role="dialog"] button:text-is("Add")');
if (addBtn) { await addBtn.click(); console.log('clicked Add'); } else { console.log('NO Add button'); }
await page.waitForTimeout(1000);
console.log('dialog now:', (await page.textContent('[role="dialog"]').catch(()=>'NO DIALOG')).replace(/\s+/g,' ').slice(0,260));
const done = await page.$('[role="dialog"] button:has-text("Done")');
if (done) await done.click();
await page.waitForTimeout(1000);
const mainText = (await page.textContent('main')).replace(/\s+/g,' ');
console.log('items:', mainText.match(/Items.{0,140}/)?.[0]);
await page.click('button:has-text("Create order")');
await page.waitForTimeout(5000);
console.log('URL after create:', page.url());
const body = (await page.textContent('main')).replace(/\s+/g,' ');
console.log('body:', body.slice(0, 500));

// product detail tab
await page.goto('http://127.0.0.1:3003/products', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
const hrefs = await page.$$eval('a[href^="/products/"]', (as) => as.map((a) => a.getAttribute('href')));
const target = hrefs.find((h) => h && /\/products\/[^/]+$/.test(h));
console.log('target product:', target);
await page.goto(`http://127.0.0.1:3003${target}`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
const tabs = await page.$$eval('main [role="tab"], main button', (els) => els.map((el) => (el.textContent ?? '').trim().slice(0, 24)).filter(Boolean));
console.log('tabs/buttons:', tabs.slice(0, 14));
const inv = await page.$('main [role="tab"]:has-text("Inventory")');
if (inv) { await inv.click(); await page.waitForTimeout(1500); }
const pbody = (await page.textContent('main')).replace(/\s+/g,' ');
const idx = pbody.search(/Stock on hand|current|aggregate/i);
console.log('inventory text:', pbody.slice(Math.max(0, idx-80), idx + 400));
await browser.close();
