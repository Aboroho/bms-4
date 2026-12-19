import { describe, expect, it } from 'vitest';
import {
  allocateProportionally,
  dec,
  discountAmount,
  formatAmount,
  formatMoney,
  formatMoneyInteger,
  lineAmount,
  mul,
  pct,
  sum,
} from '@/lib/money';

describe('money helpers', () => {
  it('never loses precision on decimals', () => {
    expect(dec('0.1').add(dec('0.2')).toString()).toBe('0.3');
    expect(dec('1234.56').mul(3).toString()).toBe('3703.68');
    expect(sum(['10.10', null, '0.20']).toString()).toBe('10.3');
  });

  it('rounds line amounts half-up to 2 decimals', () => {
    expect(lineAmount(3, '333.335').toString()).toBe('1000.01');
    expect(lineAmount(1, '0.005').toString()).toBe('0.01');
    expect(lineAmount(7, '99.99').toString()).toBe('699.93');
  });

  it('computes fixed and percent discounts and never exceeds the amount', () => {
    expect(discountAmount('1000.00', { type: 'FIXED', value: '150.00' }).toString()).toBe('150');
    expect(discountAmount('1000.00', { type: 'PERCENT', value: '12.5' }).toString()).toBe('125');
    expect(discountAmount('100.00', { type: 'FIXED', value: '150.00' }).toString()).toBe('100');
  });

  it('allocates a split proportionally with the rounding remainder on the retained line', () => {
    const parts = allocateProportionally('100.00', [1, 1, 1]);
    // The remainder lands on the retained line (index 0) so parts always sum exactly.
    expect(parts.map(String)).toEqual(['33.34', '33.33', '33.33']);
    expect(parts.reduce((total, part) => total.add(part), dec(0)).toString()).toBe('100');
  });

  it('allocates by weight and handles zero weights', () => {
    const parts = allocateProportionally('500.00', [3, 1]);
    expect(parts.map(String)).toEqual(['375', '125']);
    expect(allocateProportionally('10.00', [0, 0]).map(String)).toEqual(['0', '0']);
  });

  it('formats BDT amounts consistently', () => {
    expect(formatAmount('1234.5')).toBe('1,234.50');
    expect(formatMoney('1234.5')).toContain('1,234.50');
    expect(formatMoney(null)).toBe('৳0.00');
    expect(formatMoney('-45.5')).toBe('-৳45.50');
    expect(mul('10', '2.5').toString()).toBe('25');
    expect(pct('25', '200').toString()).toBe('12.5');
  });

  it('formats compact payment summaries as rounded integer takas', () => {
    expect(formatMoneyInteger('1500.00')).toBe('৳1,500');
    expect(formatMoneyInteger('1200.50')).toBe('৳1,201');
    expect(formatMoneyInteger('-45.50')).toBe('-৳46');
    expect(formatMoneyInteger(null)).toBe('৳0');
  });
});
