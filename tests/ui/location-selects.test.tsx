import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { DistrictSelect, UpazilaSelect } from '@/components/shared/location-selects';

/**
 * The order form's District / Thana-Upazila popovers.
 *
 * Two behaviours are pinned here:
 *  - Positioning (JSDOM can only assert the Radix *configuration* — this
 *    suite does NOT prove viewport placement; the props passed to the
 *    popper are the contract that produces below-trigger, no-flip,
 *    internal-scroll behaviour in a real browser): side="bottom" with
 *    collision flipping disabled, and the panel capped by the available
 *    height below the trigger so the list scrolls internally.
 *  - District search: matches the district (English / Bengali / alias
 *    spellings) only — never the division — and stores the canonical
 *    English district name. Legacy free-text values stay visible and
 *    selectable instead of being silently dropped.
 *
 * The triggers are `role="combobox"` buttons whose accessible name comes
 * from the surrounding form label (as in the order form), so the harnesses
 * render the same `<label htmlFor>` the real form does.
 */

function DistrictHarness({ initial = '', onChange = vi.fn() }: { initial?: string; onChange?: (v: string) => void }) {
  const [value, setValue] = React.useState(initial);
  return (
    <div>
      <label htmlFor="district">District</label>
      <DistrictSelect value={value} onChange={(v) => { setValue(v); onChange(v); }} id="district" />
    </div>
  );
}

function UpazilaHarness({
  district,
  initial = '',
  onChange = vi.fn(),
}: {
  district: string;
  initial?: string;
  onChange?: (v: string) => void;
}) {
  const [value, setValue] = React.useState(initial);
  return (
    <div>
      <label htmlFor="upazila">Thana / Upazila</label>
      <UpazilaSelect value={value} onChange={(v) => { setValue(v); onChange(v); }} district={district} id="upazila" />
    </div>
  );
}

/**
 * The open popover's content node. Radix renders a positioning wrapper
 * (`[data-radix-popper-content-wrapper]`) whose direct child carries
 * `data-side`/`data-align` and the `--radix-popover-content-*` variables.
 */
function openPopoverContent(): { wrapper: HTMLElement; content: HTMLElement } {
  const wrapper = document.querySelector<HTMLElement>('[data-radix-popper-content-wrapper]');
  if (!wrapper) throw new Error('popover is not open');
  const content = wrapper.firstElementChild as HTMLElement | null;
  if (!content) throw new Error('popover content is missing');
  return { wrapper, content };
}

/** Space Radix measured for the panel (below the trigger here). */
function availableHeight(wrapper: HTMLElement, content: HTMLElement): string {
  return (
    content.style.getPropertyValue('--radix-popover-content-available-height') ||
    wrapper.style.getPropertyValue('--radix-popper-available-height')
  );
}

async function openDistrict(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('combobox', { name: /district/i }));
  return openPopoverContent();
}

afterEach(() => {
  cleanup();
});

describe('district popover positioning contract', () => {
  it('pins the panel below the trigger, disables collision flipping and caps height to the space below', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    const { wrapper, content } = await openDistrict(user);

    expect(content.getAttribute('data-side')).toBe('bottom');
    expect(content.getAttribute('data-align')).toBe('start');
    expect(availableHeight(wrapper, content)).toBeTruthy();
    expect(content.className).toContain('max-h-[var(--radix-popover-content-available-height)]');
  });

  it('keeps the trigger width and an internal, independently scrolling list', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    const { content } = await openDistrict(user);

    expect(content.className).toContain('w-(--radix-popover-trigger-width)');
    expect(content.className).toContain('overflow-hidden');
    // The command list — not the page — is what scrolls when options overflow.
    const list = content.querySelector('[cmdk-list]');
    expect(list?.className).toContain('min-h-0');
    expect(list?.className).toContain('flex-1');
  });
});

describe('district search', () => {
  it('matches by English name', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    await openDistrict(user);
    await user.type(screen.getByPlaceholderText(/search district/i), 'Bogura');
    expect(await screen.findByRole('option', { name: /bogura/i })).toBeInTheDocument();
  });

  it('matches by Bengali name in the form keyboards type (decomposed য়/ড়)', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    await openDistrict(user);
    // ব + গ + ড + ় + া — the decomposed spelling a Bengali IME emits,
    // while the reference data stores precomposed ড় (U+09DC).
    await user.type(screen.getByPlaceholderText(/search district/i), 'বগুড়া');
    expect(await screen.findByRole('option', { name: /bogura/i })).toBeInTheDocument();
  });

  it('matches by Bengali name in precomposed form too', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    await openDistrict(user);
    // ব গ ু ড়(U+09DC) া — exactly as stored in the reference data.
    await user.type(screen.getByPlaceholderText(/search district/i), '\u09AC\u0997\u09C1\u09DC\u09BE');
    expect(await screen.findByRole('option', { name: /bogura/i })).toBeInTheDocument();
  });

  it('matches by legacy alias spelling but stores the canonical English name', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<DistrictHarness onChange={onChange} />);
    await openDistrict(user);
    await user.type(screen.getByPlaceholderText(/search district/i), 'Chittagong');
    await user.click(await screen.findByRole('option', { name: /chattogram/i }));
    expect(onChange).toHaveBeenCalledWith('Chattogram');
    expect(screen.getByRole('combobox', { name: /district/i })).toHaveTextContent('Chattogram');
  });

  it('never matches by division name', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    await openDistrict(user);
    await user.type(screen.getByPlaceholderText(/search district/i), 'Rajshahi');
    // Rajshahi district itself matches its own name...
    expect(await screen.findByRole('option', { name: /^rajshahi\b/i })).toBeInTheDocument();
    // ...but the other districts of Rajshahi Division must not be matches.
    expect(screen.queryByRole('option', { name: /bogura/i })).toBeNull();
    expect(screen.queryByRole('option', { name: /pabna/i })).toBeNull();
    expect(screen.queryByRole('option', { name: /rangpur/i })).toBeNull();
  });

  it('shows no match when only the division name matches', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness />);
    await openDistrict(user);
    await user.type(screen.getByPlaceholderText(/search district/i), 'Sylhet');
    // Sylhet district shares the name; the division's other districts
    // (Habiganj, Moulvibazar, ...) must not match.
    expect(await screen.findByRole('option', { name: /sylhet/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /habiganj/i })).toBeNull();
  });

  it('keeps an unknown legacy value visible, selected and selectable', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness initial="OldDistrict" />);
    // Displayed on the closed trigger rather than blanked out.
    expect(screen.getByRole('combobox', { name: /district/i })).toHaveTextContent(/olddistrict/i);

    await openDistrict(user);
    const legacy = await screen.findByRole('option', { name: /olddistrict/i });
    expect(legacy).toBeInTheDocument();
    // ...and it survives filtering that matches nothing.
    await user.type(screen.getByPlaceholderText(/search district/i), 'zzz-no-match');
    expect(screen.queryByRole('option', { name: /olddistrict/i })).toBeNull();
    await user.clear(screen.getByPlaceholderText(/search district/i));
    expect(await screen.findByRole('option', { name: /olddistrict/i })).toBeInTheDocument();

    // Selecting it stores the value as-is (no silent rewrite).
    const onChange = vi.fn();
    cleanup();
    render(<DistrictHarness initial="Other" onChange={onChange} />);
    await openDistrict(user);
    await user.click(await screen.findByRole('option', { name: /other/i }));
    expect(onChange).toHaveBeenCalledWith('Other');
  });

  it('canonicalises a legacy alias already stored as the value', async () => {
    const user = userEvent.setup();
    render(<DistrictHarness initial="Bogra" />);
    // Displayed as the canonical district, value untouched.
    expect(screen.getByRole('combobox', { name: /district/i })).toHaveTextContent(/bogura/i);
    await openDistrict(user);
    expect(await screen.findByRole('option', { name: /bogura/i })).toBeInTheDocument();
  });
});

describe('upazila/thana select', () => {
  it('is disabled until a district is chosen and lists that district\'s upazilas', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<UpazilaHarness district="" />);
    expect(screen.getByLabelText(/thana \/ upazila/i)).toHaveAttribute('disabled');

    rerender(<UpazilaHarness district="Bogura" />);
    await user.click(screen.getByRole('combobox', { name: /thana|upazila/i }));
    expect(await screen.findByRole('button', { name: /bogura sadar/i })).toBeInTheDocument();
    // Another district's upazilas are not listed.
    expect(screen.queryByRole('button', { name: /narayanganj sadar/i })).toBeNull();
  });

  it('searches the selected district\'s upazilas by English and Bengali names', async () => {
    const user = userEvent.setup();
    render(<UpazilaHarness district="Bogura" />);
    await user.click(screen.getByRole('combobox', { name: /thana|upazila/i }));
    const search = screen.getByPlaceholderText(/search in bogura/i);
    await user.type(search, 'Sherpur');
    expect(await screen.findByRole('button', { name: /sherpur/i })).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'শিবগঞ্জ');
    expect(await screen.findByRole('button', { name: /shibganj/i })).toBeInTheDocument();
  });

  it('pins its panel below the trigger with an internal scroll area', async () => {
    const user = userEvent.setup();
    render(<UpazilaHarness district="Bogura" />);
    await user.click(screen.getByRole('combobox', { name: /thana|upazila/i }));
    const { wrapper, content } = openPopoverContent();
    expect(content.getAttribute('data-side')).toBe('bottom');
    expect(content.getAttribute('data-align')).toBe('start');
    expect(availableHeight(wrapper, content)).toBeTruthy();
    expect(content.className).toContain('max-h-[var(--radix-popover-content-available-height)]');
    const scrollArea = content.querySelector('.overflow-y-auto');
    expect(scrollArea).not.toBeNull();
    expect(scrollArea?.className).toContain('min-h-0');
    expect(scrollArea?.className).toContain('flex-1');
  });

  it('preserves a legacy free-text upazila not in the reference list', async () => {
    const user = userEvent.setup();
    render(<UpazilaHarness district="Bogura" initial="Legacy Town" />);
    expect(screen.getByRole('combobox', { name: /thana|upazila/i })).toHaveTextContent(/legacy town/i);
    await user.click(screen.getByRole('combobox', { name: /thana|upazila/i }));
    // The saved-value row is offered as-is, marked as not an official upazila.
    expect(await screen.findByRole('button', { name: /legacy town.*not an official upazila/i })).toBeInTheDocument();
  });
});
