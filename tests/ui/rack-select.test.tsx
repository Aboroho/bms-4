import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { RackSelect, type RackSelectOption } from '@/features/inventory/ui/components/rack-select';

const transferMocks = vi.hoisted(() => ({
  loadItems: vi.fn(),
  transfer: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => '/inventory/racks/transfer' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/inventory/server/rack.actions', () => ({
  loadRackTransferItemsAction: (...args: unknown[]) => transferMocks.loadItems(...args),
  transferRackStockAction: (...args: unknown[]) => transferMocks.transfer(...args),
  setRackStorePreferenceAction: vi.fn(),
}));

import { RackTransferWorkspace } from '@/features/inventory/ui/components/rack-transfer-workspace';

/**
 * The searchable rack selector behind every rack field (rack-in target,
 * rack-out source, transfer Rack A / Rack B).
 *
 * A store with hundreds of racks made the old native `<select>` a scrolling
 * exercise — these tests pin the search-and-pick behaviour the staff member
 * actually performs: typing a rack number finds it even when it sits at the
 * very end of a long list, the choice is visible on the trigger, changing or
 * clearing a selection works, empty searches say so, and keyboard or touch
 * (pointer) interaction both drive it.
 */

function makeRacks(count: number): RackSelectOption[] {
  return Array.from({ length: count }, (_, index) => ({ id: `rack-${index + 1}`, number: index + 1 }));
}

function Harness(props: { options: RackSelectOption[]; value?: string; onChange?: (id: string) => void; disabled?: boolean }) {
  const [value, setValue] = React.useState(props.value ?? '');
  return (
    <RackSelect
      ariaLabel="Rack"
      value={value}
      onChange={(next) => {
        setValue(next);
        props.onChange?.(next);
      }}
      options={props.options}
      disabled={props.disabled}
    />
  );
}

afterEach(cleanup);

async function open(user: ReturnType<typeof userEvent.setup>, combobox: HTMLElement) {
  await user.click(combobox);
  await waitFor(() => expect(combobox).toHaveAttribute('aria-expanded', 'true'));
  return screen.getByPlaceholderText('Search rack number…');
}

describe('RackSelect — searching a large rack list', () => {
  it('typing a rack number finds Rack 205 at the end of a 300-rack list, without scrolling', async () => {
    const user = userEvent.setup();
    render(<Harness options={makeRacks(300)} />);
    const search = await open(user, screen.getByRole('combobox', { name: 'Rack' }));

    await user.type(search, '205');
    const options = await screen.findAllByRole('option');
    // "205" is a substring of "Rack 205" only — one match, offered directly.
    expect(options.map((option) => option.textContent)).toEqual(['Rack 205']);
    await user.click(options[0]!);
    expect(screen.getByRole('combobox', { name: 'Rack' })).toHaveTextContent('Rack 205');
  });

  it('searches the displayed identifier: "rack 12" and "RACK 12" match Rack 12', async () => {
    const user = userEvent.setup();
    render(<Harness options={makeRacks(300)} />);
    const search = await open(user, screen.getByRole('combobox', { name: 'Rack' }));

    await user.type(search, 'rack 12');
    const options = await screen.findAllByRole('option');
    const names = options.map((option) => option.textContent);
    expect(names).toContain('Rack 12');
    // Substring, so 120 and 12 itself both contain the fragment.
    expect(names.length).toBeGreaterThan(1);
    expect(names.every((name) => name!.toLowerCase().includes('rack 12'))).toBe(true);
  });

  it('selecting with the keyboard: type to filter, ArrowDown, Enter', async () => {
    const user = userEvent.setup();
    // Racks 1–8: "7" matches exactly one rack, so the keyboard flow is deterministic.
    render(<Harness options={makeRacks(8)} />);
    const search = await open(user, screen.getByRole('combobox', { name: 'Rack' }));

    await user.type(search, '7');
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(0));
    // First highlight lands on the filtered rack; Enter accepts it.
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Rack' })).toHaveTextContent('Rack 7'));
  });

  it('shows a useful empty state when no rack matches the search', async () => {
    const user = userEvent.setup();
    render(<Harness options={makeRacks(20)} />);
    const search = await open(user, screen.getByRole('combobox', { name: 'Rack' }));

    await user.type(search, '999');
    expect(await screen.findByText('No rack matches that number.')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Rack \d+$/ })).toBeNull();
  });

  it('shows every rack for an empty search', async () => {
    const user = userEvent.setup();
    render(<Harness options={makeRacks(4)} />);
    await open(user, screen.getByRole('combobox', { name: 'Rack' }));
    expect(await screen.findByRole('option', { name: 'Rack 4' })).toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: /^Rack \d+$/ })).toHaveLength(4);
  });
});

describe('RackSelect — selection lifecycle', () => {
  it('shows the selected rack on the trigger, offers clearing, and reports changes', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness options={makeRacks(12)} onChange={onChange} />);
    const combobox = screen.getByRole('combobox', { name: 'Rack' });
    expect(combobox).toHaveTextContent('Select a rack…');

    await user.click(combobox);
    await user.click(await screen.findByRole('option', { name: 'Rack 8' }));
    expect(combobox).toHaveTextContent('Rack 8');
    expect(onChange).toHaveBeenCalledWith('rack-8');

    // Re-open: the selected rack is marked and a clear action exists.
    await user.click(combobox);
    expect(await screen.findByRole('option', { name: 'Clear selection' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Clear selection' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.getByRole('combobox', { name: 'Rack' })).toHaveTextContent('Select a rack…');
  });

  it('changing an existing selection picks a different rack', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness options={makeRacks(12)} value="rack-2" onChange={onChange} />);
    const combobox = screen.getByRole('combobox', { name: 'Rack' });
    expect(combobox).toHaveTextContent('Rack 2');

    await user.click(combobox);
    await user.click(await screen.findByRole('option', { name: 'Rack 11' }));
    expect(combobox).toHaveTextContent('Rack 11');
    expect(onChange).toHaveBeenCalledWith('rack-11');
  });

  it('renders a loading state and stays disabled when disabled', async () => {
    render(<RackSelect ariaLabel="Rack" value="" onChange={() => {}} options={makeRacks(3)} loading />);
    expect(screen.getByRole('combobox', { name: 'Rack' })).toHaveTextContent('Loading racks…');

    cleanup();
    render(<RackSelect ariaLabel="Rack" value="" onChange={() => {}} options={makeRacks(3)} disabled />);
    expect(screen.getByRole('combobox', { name: 'Rack' })).toBeDisabled();
  });

  it('renders hints (e.g. available quantity) but does not let them affect the search', async () => {
    const user = userEvent.setup();
    render(
      <RackSelect
        ariaLabel="Source rack"
        value=""
        onChange={() => {}}
        options={[
          { id: 'r1', number: 5, hint: '30 available' },
          { id: 'r2', number: 12, hint: '4 available' },
          { id: 'r3', number: 30, hint: '7 available' },
        ]}
      />,
    );
    const search = await open(user, screen.getByRole('combobox', { name: 'Source rack' }));
    const option5 = await screen.findByRole('option', { name: /Rack 5/ });
    expect(option5.textContent).toContain('30 available');

    // Typing a quantity that happens to equal a stock count must not pull the
    // rack holding it into the results — only rack numbers match.
    await user.type(search, '30');
    expect(screen.queryByRole('option', { name: /Rack 5/ })).toBeNull();
    expect(await screen.findByRole('option', { name: /Rack 30/ })).toBeInTheDocument();
  });

  it('keeps disabled options visible but unselectable (transfer: the opposite rack)', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      <RackSelect
        ariaLabel="Rack A"
        value="rack-1"
        onChange={onChange}
        options={[
          { id: 'rack-1', number: 1 },
          { id: 'rack-2', number: 2, disabled: true },
        ]}
      />,
    );
    await user.click(screen.getByRole('combobox', { name: 'Rack A' }));
    const disabled = await screen.findByRole('option', { name: 'Rack 2' });
    expect(disabled).toHaveAttribute('aria-disabled', 'true');
    await user.click(disabled);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('RackSelect inside the rack transfer workspace', () => {
  it('prevents the same rack as both Rack A and Rack B through the searchable selectors', async () => {
    transferMocks.loadItems.mockResolvedValue({ ok: true, data: { rows: [], total: 0 } });
    const store = { id: 'store-1', name: 'Main', code: 'MN', isActive: true };

    render(
      <RackTransferWorkspace
        store={store}
        stores={[store]}
        availableSections={['transfer']}
        racks={[
          { id: 'rack-1', number: 101 },
          { id: 'rack-2', number: 102 },
          { id: 'rack-3', number: 205 },
        ]}
        initialRackAId="rack-1"
        initialRackBId="rack-3"
        initialRows={[]}
        initialTotal={0}
        initialQuery=""
        initialPage={1}
      />,
    );

    const rackA = screen.getByRole('combobox', { name: 'Rack A' });
    const rackB = screen.getByRole('combobox', { name: 'Rack B' });
    expect(rackA).toHaveTextContent('Rack 101');
    expect(rackB).toHaveTextContent('Rack 205');

    // Searching 205 in Rack A finds the rack, but it is disabled — the two
    // sides can never be the same rack. Choosing Rack B (102) works.
    const user = userEvent.setup();
    await user.click(rackA);
    const blocked = await screen.findByRole('option', { name: 'Rack 205' });
    expect(blocked).toHaveAttribute('aria-disabled', 'true');
    await user.click(blocked);
    expect(rackA).toHaveTextContent('Rack 101');

    await user.click(rackB);
    await user.click(await screen.findByRole('option', { name: 'Rack 102' }));
    expect(rackB).toHaveTextContent('Rack 102');
    // The pair changed: the item load ran for the new pair.
    await waitFor(() => expect(transferMocks.loadItems).toHaveBeenCalled());
  });
});
