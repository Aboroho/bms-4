import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:3003';
const results = [];
let page;

async function check(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, String(error).split('\n')[0].slice(0, 170)]);
  }
}

async function login(email, password) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('#identifier', email);
  await page.fill('#password', password);
  await page.click('button[type=submit]');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20000 });
}

const browser = await chromium.launch({ executablePath: '/tmp/chromium', args: ['--no-sandbox'] });
const context = await browser.newContext();
page = await context.newPage();
page.setDefaultTimeout(25000);

await check('login as administrator', () => login('admin@bms.local', 'Admin@12345'));

await check('nav shows Orders with Create Order, plus Catalogue/Inventory/Stock/Reports/People', async () => {
  const body = await page.textContent('body');
  for (const label of ['Create Order', 'Orders', 'Catalogue', 'Inventory', 'Stock', 'Reports', 'People']) {
    if (!body.includes(label)) throw new Error(`missing ${label}`);
  }
});

await check('role editor opens and shows the permission catalogue', async () => {
  await page.goto(`${BASE}/admin/roles`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.click('main button:has-text("Edit permissions")');
  await page.waitForTimeout(1200);
  const body = await page.textContent('body');
  for (const label of ['Orders', 'Inventory', 'Elevated']) {
    if (!body.includes(label)) throw new Error(`dialog missing ${label}`);
  }
  await page.keyboard.press('Escape');
});

await check('admin users page lists demo users', async () => {
  await page.goto(`${BASE}/admin/users`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const body = await page.textContent('main');
  if (!body.includes('admin@bms.local')) throw new Error('admin user missing');
  if (!body.includes('staff@bms.local')) throw new Error('staff user missing');
});

await check('create-order flow creates a real order', async () => {
  await page.goto(`${BASE}/orders/new`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await page.fill('#customerPhone', '017' + Math.floor(Math.random() * 9e7 + 1e7));
  await page.fill('#customerName', 'Demo Buyer');
  await page.fill('#deliveryAddress', 'Demo Street 12, Bogura');
  const district = await page.$('#deliveryDistrict, button[aria-haspopup="listbox"]:has-text("Choose district")');
  if (district) {
    await district.click();
    await page.waitForTimeout(700);
    const option = await page.$('[role="listbox"] [role="option"], [role="option"]');
    if (option) await option.click();
    await page.waitForTimeout(700);
    const upazila = await page.$('button:has-text("Choose a district first"), #deliveryUpazila');
    if (upazila) {
      await upazila.click().catch(() => {});
      await page.waitForTimeout(700);
      const opt2 = await page.$('[role="listbox"] [role="option"], [role="option"]');
      if (opt2) await opt2.click().catch(() => {});
    }
  }
  await page.click('button:has-text("Add products")');
  await page.waitForTimeout(1200);
  await page.click('[role="dialog"] >> text=Classic Canvas Casual Shoe');
  await page.waitForTimeout(800);
  await page.click('[role="dialog"] button:has-text("Add")');
  await page.waitForTimeout(800);
  const done = await page.$('[role="dialog"] button:has-text("Done")');
  if (done) await done.click();
  await page.waitForTimeout(800);
  await page.click('button:has-text("Create order")');
  await page.waitForURL(/\/orders\/[a-z0-9]{15,}/i, { timeout: 25000 });
});

await check('orders page lists the created order', async () => {
  await page.goto(`${BASE}/orders`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const body = await page.textContent('main');
  if (!/ORD-\d+/.test(body)) throw new Error('no order code visible');
});

await check('order detail renders', async () => {
  const href = await page.$$eval('a[href^="/orders/"]', (as) => as
    .map((a) => a.getAttribute('href'))
    .find((h) => h && /^\/orders\/[a-z0-9]{15,}$/i.test(h)));
  if (!href) throw new Error('no order detail link on list page');
  await page.goto(`${BASE}${href}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const custTab = await page.$('main button:has-text("Customer & courier"), main [role="tab"]:has-text("Customer & courier")');
  if (custTab) { await custTab.click(); await page.waitForTimeout(1200); }
  const body = await page.textContent('main');
  if (!/Demo Buyer|017\d/.test(body)) throw new Error('customer not shown');
});

await check('stock page shows per-bucket figures', async () => {
  await page.goto(`${BASE}/stock`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const body = await page.textContent('main');
  if (!/Order|Stock/i.test(body)) throw new Error('no bucket headings');
});

await check('product detail Inventory tab shows per-store buckets + business-wide aggregate', async () => {
  await page.goto(`${BASE}/products`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const hrefs = await page.$$eval('a[href^="/products/"]', (as) => as.map((a) => a.getAttribute('href')));
  const target = hrefs.find((href) => /\/products\/[^/]+$/.test(href ?? '') && href !== '/products/new');
  if (!target) throw new Error('no product link');
  await page.goto(`${BASE}${target}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const tab = await page.$('main [role="tab"]:has-text("Inventory"), main button:has-text("Inventory")');
  if (tab) { await tab.click(); await page.waitForTimeout(1200); }
  const body = await page.textContent('main');
  if (!/On hand/i.test(body)) throw new Error('no per-store stock buckets');
  if (!/Business-wide|total/i.test(body)) throw new Error('no business-wide aggregate bucket');
});

await check('admin roles page lists SYSTEM templates', async () => {
  await page.goto(`${BASE}/admin/roles`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const body = await page.textContent('main');
  for (const role of ['Business Administrator', 'Counter Assistant', 'Store Manager', 'Order Staff', 'Catalog & Party Manager']) {
    if (!body.includes(role)) throw new Error(`missing role ${role}`);
  }
});

await check('settings page loads', async () => {
  await page.goto(`${BASE}/settings/general`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
});

await check('logout', async () => {
  await context.clearCookies();
});

await check('staff login sees restricted nav (no People)', async () => {
  await login('staff@bms.local', 'Staff@12345');
  const links = await page.$$eval('a[href^="/"]', (as) => as.map((a) => `${a.getAttribute('href')} ${(a.textContent ?? '')}`));
  const nav = links.join(' | ');
  if (/\/admin\/users/.test(nav)) throw new Error('admin people visible to staff');
  if (!/\/orders( |")/.test(nav)) throw new Error('Orders missing for staff');
  if (!/\/stock( |")/.test(nav)) throw new Error('Stock missing for staff');
});

await check('staff cannot open admin roles editor', async () => {
  await page.goto(`${BASE}/admin/roles`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  const body = await page.textContent('body');
  if (/New global role/.test(body) && !/permission|denied|not allowed|403|Sign in/i.test(body)) {
    throw new Error('roles editor fully visible');
  }
});

await check('staff create-order nav visible (has assigned stores)', async () => {
  await page.goto(`${BASE}/orders/new`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const body = await page.textContent('main');
  if (!/customer|phone|store/i.test(body)) throw new Error('order form did not render: ' + body.replace(/\s+/g, ' ').slice(0, 120));
});

await browser.close();

let failed = 0;
for (const [status, name, error] of results) {
  if (status === 'FAIL') failed += 1;
  console.log(`${status} ${name}${error ? ' — ' + error : ''}`);
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
