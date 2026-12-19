import { describe, expect, it } from 'vitest';
import {
  assertHttpsPublicWebhookUrl,
  isPublicEcommerceWebhookIp,
  resolveSafeEcommerceWebhookTarget,
} from '@/features/ecommerce/infrastructure/webhook-security';

describe('Ecommerce webhook SSRF protections', () => {
  it('recognizes loopback, private, link-local, reserved and public IP ranges', () => {
    for (const address of ['0.0.0.0', '10.4.5.6', '100.64.0.1', '127.0.0.1', '169.254.10.20', '172.31.1.2', '192.168.0.1', '198.18.0.1', '203.0.113.2', '224.0.0.1', '::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', '::ffff:127.0.0.1', '2001:db8::1']) {
      expect(isPublicEcommerceWebhookIp(address), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
      expect(isPublicEcommerceWebhookIp(address), address).toBe(true);
    }
  });

  it('rejects non-HTTPS URLs, credentials, local names, private literals and nonstandard ports', () => {
    for (const value of [
      'http://hooks.example.com/events',
      'https://user:password@hooks.example.com/events',
      'https://localhost/events',
      'https://service.internal/events',
      'https://127.0.0.1/events',
      'https://[::1]/events',
      'https://hooks.example.com:8443/events',
      'https://hooks.example.com/events?api_key=secret',
    ]) {
      expect(() => assertHttpsPublicWebhookUrl(value), value).toThrow();
    }
    expect(assertHttpsPublicWebhookUrl('https://hooks.example.com/events').hostname).toBe('hooks.example.com');
  });

  it('resolves hostnames, rejects mixed public/private answers, and pins an allowed address', async () => {
    const target = await resolveSafeEcommerceWebhookTarget('https://hooks.example.com/events', async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    expect(target).toMatchObject({ address: '93.184.216.34', family: 4 });

    await expect(resolveSafeEcommerceWebhookTarget('https://hooks.example.com/events', async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.8', family: 4 },
    ])).rejects.toThrow();
    await expect(resolveSafeEcommerceWebhookTarget('https://hooks.example.com/events', async () => [])).rejects.toThrow();
  });
});
