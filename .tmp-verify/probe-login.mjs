import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: '/tmp/chromium', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:3003/login', { waitUntil: 'networkidle' });
console.log('URL:', page.url());
const inputs = await page.$$eval('input, button', (els) =>
  els.map((el) => `${el.tagName.toLowerCase()}[name=${el.getAttribute('name') ?? '-'}][type=${el.getAttribute('type') ?? '-'}][id=${el.id || '-'}] "${(el.textContent ?? '').trim().slice(0, 30)}"`));
console.log(inputs.join('\n'));
await browser.close();
