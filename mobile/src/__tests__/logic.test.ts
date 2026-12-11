import { addMoney, subMoney, mulQty, formatMoney, toPaisa, fromPaisa, isPositiveMoney } from '@/lib/money';
import { can, canAny, canAll } from '@/lib/permissions';
import { INTERNAL_TRANSITIONS, changeableTargets, permissionForTransition, PRE_DISPATCH_STATUSES } from '@/features/orders/status';

describe('money (decimal strings, no float arithmetic)', () => {
  it('adds decimal strings exactly', () => {
    expect(addMoney('0.1', '0.2')).toBe('0.30');
    expect(addMoney('10.50', '2.75')).toBe('13.25');
    expect(addMoney('999999.99', '0.01')).toBe('1000000.00');
  });

  it('subtracts and handles negatives', () => {
    expect(subMoney('5', '7.25')).toBe('-2.25');
    expect(subMoney('10', '10')).toBe('0.00');
  });

  it('multiplies by quantity', () => {
    expect(mulQty(3, '199.99')).toBe('599.97');
    expect(mulQty(0, '100')).toBe('0.00');
  });

  it('formats with the BDT symbol', () => {
    expect(formatMoney('12500')).toContain('৳');
    expect(formatMoney('12500')).toContain('12,500');
  });

  it('parses to paisa and back', () => {
    expect(toPaisa('1.05')).toBe(105n);
    expect(fromPaisa(105n)).toBe('1.05');
    expect(isPositiveMoney('0.01')).toBe(true);
    expect(isPositiveMoney('0')).toBe(false);
  });
});

describe('permissions', () => {
  const admin = { role: { isAdministrator: true }, permissions: [] as string[] };
  const staff = { role: { isAdministrator: false }, permissions: ['orders.view', 'orders.status_override'] };

  it('administrators bypass every check', () => {
    expect(can(admin, 'users.manage')).toBe(true);
    expect(can(admin, 'reports.profit')).toBe(true);
  });

  it('staff need the exact grant', () => {
    expect(can(staff, 'orders.view')).toBe(true);
    expect(can(staff, 'orders.create')).toBe(false);
  });

  it('legacy orders.status_override alias still counts', () => {
    expect(can(staff, 'orders.status.override')).toBe(true);
  });

  it('canAny / canAll', () => {
    expect(canAny(staff, ['orders.create', 'orders.view'])).toBe(true);
    expect(canAll(staff, ['orders.create', 'orders.view'])).toBe(false);
  });
});

describe('order status rules (ported matrix)', () => {
  it('CONFIRMED never jumps directly to DISPATCHED', () => {
    expect(INTERNAL_TRANSITIONS.CONFIRMED).not.toContain('DISPATCHED');
    expect(INTERNAL_TRANSITIONS.CONFIRMED).toContain('READY_TO_DISPATCH');
  });

  it('CANCELLED only returns to PENDING', () => {
    expect(INTERNAL_TRANSITIONS.CANCELLED).toEqual(['PENDING']);
  });

  it('pre-dispatch statuses are the creatable set', () => {
    expect(PRE_DISPATCH_STATUSES).toEqual(['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH']);
  });

  it('picks the right permission for the target status', () => {
    expect(permissionForTransition('CONFIRMED')).toBe('orders.confirm');
    expect(permissionForTransition('CANCELLED')).toBe('orders.cancel');
    expect(permissionForTransition('DISPATCHED')).toBe('orders.dispatch');
    expect(permissionForTransition('ON_HOLD')).toBe('orders.hold');
    expect(permissionForTransition('DISPATCHED', true)).toBe('orders.status.override');
  });

  it('changeable targets respect the action schema enum', () => {
    expect(changeableTargets('DISPATCHED')).toEqual([]);
    expect(changeableTargets('CONFIRMED')).toEqual(['READY_TO_DISPATCH', 'ON_HOLD', 'CANCELLED']);
  });
});
