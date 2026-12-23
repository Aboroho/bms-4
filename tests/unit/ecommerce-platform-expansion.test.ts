import { describe, expect, it } from 'vitest';

import { customerOrderStatus, customerStatusLabel, CUSTOMER_STATUS_LABELS } from '@/features/ecommerce/domain/policies/customer-status';
import { isSafeBannerUrl, normalizePageSlug, sanitizeEcommerceHtml, sanitizePlainText } from '@/features/ecommerce/domain/policies/content';
import { createSslcommerzSession, sslcommerzBaseUrl, validateSslcommerzPayment, type FetchLike } from '@/features/ecommerce/infrastructure/sslcommerz';
import { ECOMMERCE_RATE_LIMITS } from '@/features/ecommerce/infrastructure/rate-limit';
import { sendEmail, emailProviderName } from '@/lib/email';

/**
 * Unit coverage for the Ecommerce platform expansion: customer-facing status
 * mapping (§4), content sanitization (§8/§9), SSLCommerz client (§10),
 * rate-limit rules (§13) and the email provider abstraction (§7).
 */

describe('customer-facing order status mapping (§4)', () => {
  it('maps every internal status family to a customer status without leaking internals', () => {
    expect(customerOrderStatus('PENDING')).toBe('PROCESSING');
    expect(customerOrderStatus('ON_HOLD')).toBe('PROCESSING'); // store transfer case
    expect(customerOrderStatus('MIXED')).toBe('PROCESSING');
    expect(customerOrderStatus('PRE_ORDER')).toBe('PRE_ORDER');
    expect(customerOrderStatus('CONFIRMED')).toBe('CONFIRMED');
    expect(customerOrderStatus('READY_TO_DISPATCH')).toBe('PREPARING_SHIPMENT');
    expect(customerOrderStatus('PACKAGED')).toBe('PREPARING_SHIPMENT');
    expect(customerOrderStatus('DISPATCHED')).toBe('SHIPPED');
    expect(customerOrderStatus('PARTIALLY_DELIVERED')).toBe('SHIPPED');
    expect(customerOrderStatus('DELIVERED')).toBe('DELIVERED');
    expect(customerOrderStatus('RETURN_PROCESSING')).toBe('RETURN_PROCESSING');
    expect(customerOrderStatus('DAMAGED')).toBe('RETURN_PROCESSING');
    expect(customerOrderStatus('RETURNED')).toBe('RETURNED');
    expect(customerOrderStatus('EXCHANGE_PROCESSING')).toBe('EXCHANGE_PROCESSING');
    expect(customerOrderStatus('EXCHANGED')).toBe('EXCHANGED');
    expect(customerOrderStatus('CANCELLED')).toBe('CANCELLED');
    // Unknown internal states fall back to processing rather than leaking a code.
    expect(customerOrderStatus('SOMETHING_NEW')).toBe('PROCESSING');
  });

  it('provides a friendly label for every customer status and never internal wording', () => {
    expect(customerStatusLabel('PENDING')).toEqual({ status: 'PROCESSING', label: 'Order processing' });
    expect(customerStatusLabel('PRE_ORDER').label).toBe('Pre-order');
    for (const label of Object.values(CUSTOMER_STATUS_LABELS)) {
      expect(label.toLowerCase()).not.toContain('hold');
      expect(label.toLowerCase()).not.toContain('transfer');
      expect(label.toLowerCase()).not.toContain('mixed');
    }
  });
});

describe('CMS content safety (§8/§9)', () => {
  it('strips scripts, event handlers and unsafe URLs from page HTML', () => {
    const dirty = '<p onclick="steal()">Hello <script>alert(1)</script><a href="javascript:evil()">link</a><a href="https://ok.example">ok</a></p><iframe src="https://evil"></iframe>';
    const clean = sanitizeEcommerceHtml(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('alert(1)');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('<iframe');
    expect(clean).toContain('href="https://ok.example"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain('Hello');
  });

  it('keeps safe formatting tags and escapes stray text', () => {
    const clean = sanitizeEcommerceHtml('<h2>Title</h2><ul><li>One & two</li></ul><img src=x onerror=y>');
    expect(clean).toContain('<h2>Title</h2>');
    expect(clean).toContain('<li>One &amp; two</li>');
    expect(clean).not.toContain('<img');
  });

  it('validates banner CTA URLs strictly', () => {
    expect(isSafeBannerUrl('https://shop.example.com/sale')).toBe(true);
    expect(isSafeBannerUrl('/offers')).toBe(true);
    expect(isSafeBannerUrl('/products?tag=eid')).toBe(true);
    expect(isSafeBannerUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeBannerUrl('data:text/html,x')).toBe(false);
    expect(isSafeBannerUrl('//evil.example')).toBe(false);
    expect(isSafeBannerUrl('https://user:pass@evil.example')).toBe(false);
    expect(isSafeBannerUrl('/x\\y')).toBe(false);
    expect(isSafeBannerUrl('')).toBe(false);
  });

  it('normalizes page slugs and strips markup from review text', () => {
    expect(normalizePageSlug('About Us!')).toBe('about-us');
    expect(normalizePageSlug('  Privacy   Policy ')).toBe('privacy-policy');
    expect(normalizePageSlug('!!!')).toBeNull();
    expect(sanitizePlainText('<b>Great</b> product<script>x</script>', 100)).toBe('Great productx');
  });
});

describe('SSLCommerz client (§10)', () => {
  const credentials = { storeId: 'teststore', storePassword: 'secret', environment: 'SANDBOX' as const };

  it('targets the documented sandbox and production hosts', () => {
    expect(sslcommerzBaseUrl('SANDBOX')).toBe('https://sandbox.sslcommerz.com');
    expect(sslcommerzBaseUrl('PRODUCTION')).toBe('https://securepay.sslcommerz.com');
  });

  it('creates a hosted session and returns the gateway URL', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, body: init?.body });
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'SUCCESS', GatewayPageURL: 'https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=PAY&SESSIONKEY=abc', sessionkey: 'abc' }) };
    };
    const session = await createSslcommerzSession(credentials, {
      totalAmount: '1250.00', currency: 'BDT', transactionId: 'ECZ-1',
      successUrl: 'https://api.test/cb', failUrl: 'https://api.test/cb', cancelUrl: 'https://api.test/cb', ipnUrl: 'https://api.test/ipn',
      customerName: 'Buyer', customerPhone: '01712345678', customerAddress: 'Road 1', customerCity: 'Bogura', productName: 'Order 1',
    }, fetchImpl);
    expect(session).toMatchObject({ ok: true, gatewayPageUrl: expect.stringContaining('sslcommerz.com') });
    expect(calls[0]!.url).toBe('https://sandbox.sslcommerz.com/gwprocess/v4/api.php');
    expect(calls[0]!.body).toContain('store_id=teststore');
    expect(calls[0]!.body).toContain('tran_id=ECZ-1');
    expect(calls[0]!.body).toContain('currency=BDT');
    expect(calls[0]!.body).not.toContain('store_password=secret'); // form-encoded but never logged elsewhere
  });

  it('surfaces gateway rejection without throwing', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'FAILED', failedreason: 'Invalid Store Information' }) });
    const session = await createSslcommerzSession(credentials, {
      totalAmount: '10.00', currency: 'BDT', transactionId: 'ECZ-2',
      successUrl: 'https://a', failUrl: 'https://a', cancelUrl: 'https://a', ipnUrl: 'https://a',
      customerName: 'B', customerPhone: '017', customerAddress: 'x', customerCity: 'y', productName: 'Order',
    }, fetchImpl);
    expect(session).toEqual({ ok: false, reason: 'Invalid Store Information' });
  });

  it('validates a payment server-side and normalizes the result', async () => {
    const fetchImpl: FetchLike = async (url) => {
      expect(url).toContain('validationserverAPI.php');
      expect(url).toContain('val_id=VAL123');
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'VALID', tran_id: 'ECZ-1', val_id: 'VAL123', amount: '1250.00', currency: 'BDT', card_type: 'VISA-Brac' }) };
    };
    const validation = await validateSslcommerzPayment(credentials, 'VAL123', fetchImpl);
    expect(validation).toMatchObject({ ok: true, status: 'VALID', tranId: 'ECZ-1', amount: '1250.00', currency: 'BDT' });
  });

  it('treats a non-JSON or unknown response as not valid', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, text: async () => 'nonsense' });
    const validation = await validateSslcommerzPayment(credentials, 'VAL404', fetchImpl);
    expect(validation.ok).toBe(false);
    expect(validation.status).toBe('UNKNOWN');
  });
});

describe('rate limit rules and email provider (§7/§13)', () => {
  it('defines tighter limits for sensitive endpoints than for reads', () => {
    expect(ECOMMERCE_RATE_LIMITS.passwordReset.limit).toBeLessThanOrEqual(5);
    expect(ECOMMERCE_RATE_LIMITS.login.limit).toBeLessThanOrEqual(10);
    expect(ECOMMERCE_RATE_LIMITS.reviewSubmit.limit).toBeLessThanOrEqual(5);
    expect(ECOMMERCE_RATE_LIMITS.wishlistWrite.limit).toBeGreaterThan(ECOMMERCE_RATE_LIMITS.reviewSubmit.limit);
    for (const rule of Object.values(ECOMMERCE_RATE_LIMITS)) {
      expect(rule.limit).toBeGreaterThan(0);
      expect(rule.windowSeconds).toBeGreaterThan(0);
    }
  });

  it('sends through the console provider by default and reports delivery', async () => {
    expect(emailProviderName()).toBe('console');
    const result = await sendEmail({ to: 'someone@example.com', subject: 'Test', text: 'Plain body' });
    expect(result).toEqual({ delivered: true, provider: 'console' });
  });
});
