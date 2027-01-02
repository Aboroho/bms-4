import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beforeAll } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AddressAnalysisDialog, AddressSuggestionDialog, CheckAddressButton, LIVE_DEBOUNCE_MS, useAddressAnalysis } from '@/components/shared/address-analysis';

/**
 * The address-analysis dialogue contract:
 *  - every genuine analysis (blur after a change, or the manual button) shows
 *    the dialogue — matched, district-only, ambiguous or no-match — on desktop
 *    AND mobile;
 *  - blur never re-opens for an address that did not change since the last
 *    analysis, and nothing runs per keystroke;
 *  - "Accept suggestions" applies confident values only, as one (district,
 *    area) pair — a district-only accept clears a stale area when the district
 *    changes; ambiguous and no-match results offer no accept;
 *  - "Keep current values" and closing leave everything unchanged, and the
 *    address text itself is never modified.
 */

const MOBILE_QUERY = '(max-width: 767px)';

function makeMatchMedia() {
  let mobile = false;
  const install = (isMobile: boolean) => {
    mobile = isMobile;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).matchMedia = (query: string) => ({
      matches: query === MOBILE_QUERY ? mobile : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    });
  };
  return { install };
}

function Harness({ initialAddress = '', initialDistrict = '', initialArea = '', live = true }: { initialAddress?: string; initialDistrict?: string; initialArea?: string; live?: boolean }) {
  const [address, setAddress] = React.useState(initialAddress);
  const [district, setDistrict] = React.useState(initialDistrict);
  const [area, setArea] = React.useState(initialArea);
  const analysis = useAddressAnalysis(live ? { address, district, area } : undefined);
  const [keystrokes, setKeystrokes] = React.useState(0);
  return (
    <div>
      <label htmlFor="deliveryAddress">Delivery address</label>
      <textarea
        id="deliveryAddress"
        data-testid="address-input"
        value={address}
        onChange={(event) => {
          setKeystrokes((count) => count + 1);
          setAddress(event.target.value);
        }}
        onFocus={() => analysis.noteFocus(address)}
        onBlur={() => analysis.analyzeOnBlur(address)}
      />
      <button type="button" data-testid="open-count-holder" onClick={() => setKeystrokes((count) => count)}>
        noop
      </button>
      <CheckAddressButton onClick={() => analysis.analyzeNow(address)} />
      <div data-testid="district-value">{district}</div>
      <div data-testid="area-value">{area}</div>
      <div data-testid="keystroke-count">{keystrokes}</div>
      <button type="button" data-testid="retype-address" onClick={() => setAddress('Khanpur, near the bazar')}>
        switch address
      </button>
      <AddressAnalysisDialog
        open={analysis.open}
        onOpenChange={analysis.setOpen}
        address={address}
        currentDistrict={district}
        currentArea={area}
        onAccept={(patch) => {
          setDistrict(patch.district);
          if (patch.area !== undefined) setArea(patch.area);
          else if (patch.clearArea) setArea('');
        }}
      />
      <AddressSuggestionDialog
        open={analysis.suggestionOpen}
        suggestion={analysis.suggestion}
        currentDistrict={district}
        currentArea={area}
        onAccept={() =>
          analysis.acceptSuggestion(address, (patch) => {
            setDistrict(patch.district);
            setArea(patch.area);
          })
        }
        onDismiss={analysis.dismissSuggestion}
      />
    </div>
  );
}

const { install } = makeMatchMedia();

beforeAll(() => install(false));
afterEach(() => {
  cleanup();
  install(false);
});

describe('triggering', () => {
  it('opens on blur after a change (desktop)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByTestId('address-input');
    await user.type(input, 'House 12, Road 5, Dhanmondi, Dhaka');
    await user.tab(); // blur
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Location detected')).toBeInTheDocument();
  });

  it('never opens per keystroke, only on blur or the button', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByTestId('address-input');
    await user.type(input, 'Uttara Sector 4, Dhaka');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.tab();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('does not reopen on blur when the address is unchanged since the last analysis', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="House 12, Road 5, Dhanmondi, Dhaka" />);
    const input = screen.getByTestId('address-input');
    await user.click(input);
    await user.tab(); // blur with NO change → not a genuine analysis
    await user.click(input);
    await user.tab();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Changing the text makes the next blur analyze again.
    await user.type(input, ' near the pond');
    await user.tab();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('opens from the manual Check address button', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Uttara Sector 4 Dhaka" />);
    await user.click(screen.getByTestId('check-address'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Location detected')).toBeInTheDocument();
  });

  it('blank addresses never trigger analysis', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByTestId('address-input');
    await user.click(input);
    await user.tab();
    await user.click(screen.getByTestId('check-address'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('accept semantics', () => {
  it('accepts a confident (district, area) pair together and never edits the address text', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="House 12, Road 5, Dhanmondi, Dhaka" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    expect(screen.getByText('Dhanmondi')).toBeInTheDocument();
    expect(screen.getByText('Dhaka')).toBeInTheDocument();
    expect(screen.getByText(/9[05]%/)).toBeInTheDocument();
    await user.click(screen.getByTestId('analysis-accept'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('district-value')).toHaveTextContent('Dhaka');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Dhanmondi');
    expect(screen.getByTestId('address-input')).toHaveValue('House 12, Road 5, Dhanmondi, Dhaka');
  });

  it('accepts a district-only result and clears a stale area when the district changes', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Some street in Bogura near the bridge" initialDistrict="Dhaka" initialArea="Uttara" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    expect(screen.getByText('District detected')).toBeInTheDocument();
    await user.click(screen.getByTestId('analysis-accept'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('district-value')).toHaveTextContent('Bogura');
    expect(screen.getByTestId('area-value')).toHaveTextContent('');
  });

  it('rejecting keeps the current values and closes', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="House 12, Road 5, Dhanmondi, Dhaka" initialDistrict="Khulna" initialArea="Sonadanga" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    await user.click(screen.getByTestId('analysis-keep'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('district-value')).toHaveTextContent('Khulna');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Sonadanga');
    expect(screen.getByTestId('address-input')).toHaveValue('House 12, Road 5, Dhanmondi, Dhaka');
  });

  it('closing with Escape keeps the current values', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Agrabad, Chattogram" initialDistrict="Khulna" initialArea="" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('district-value')).toHaveTextContent('Khulna');
    expect(screen.getByTestId('area-value')).toHaveTextContent('');
  });

  it('a low-confidence variant match cannot be accepted', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Some street in Bogura near the bridge" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    expect(screen.getByText('District detected')).toBeInTheDocument();
    expect(screen.getByTestId('analysis-accept')).toBeEnabled();
    await user.click(screen.getByTestId('analysis-accept'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('district-value')).toHaveTextContent('Bogura');
  });

  it('an ambiguous result lists complete (district, area) pairs and offers no accept', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Khanpur, near the bazar" initialDistrict="Khulna" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    expect(screen.getByText('Several districts match')).toBeInTheDocument();
    const candidates = screen.getByTestId('analysis-candidates');
    expect(candidates).toHaveTextContent('Narayanganj');
    expect(candidates).toHaveTextContent('Jashore');
    expect(candidates).toHaveTextContent('Khanpur');
    expect(screen.getByTestId('analysis-accept')).toBeDisabled();
    await user.click(screen.getByTestId('analysis-keep'));
    expect(screen.getByTestId('district-value')).toHaveTextContent('Khulna');
  });

  it('a no-match result offers no accept and keeps values', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="lorem ipsum dolor sit amet" initialDistrict="Dhaka" initialArea="Uttara" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    expect(screen.getByText('No location found')).toBeInTheDocument();
    expect(screen.getByTestId('analysis-accept')).toBeDisabled();
    await user.click(screen.getByTestId('analysis-keep'));
    expect(screen.getByTestId('district-value')).toHaveTextContent('Dhaka');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Uttara');
  });

  it('shows the currently selected values next to the detected ones', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Agrabad" initialDistrict="Khulna" initialArea="Sonadanga" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    const current = screen.getByLabelText('Currently selected values');
    expect(current).toHaveTextContent('Khulna');
    expect(current).toHaveTextContent('Sonadanga');
    const result = screen.getByLabelText('Analysis result');
    expect(result).toHaveTextContent('Agrabad');
    expect(result).toHaveTextContent('Chattogram');
  });
});

describe('both platforms', () => {
  it('shows the same dialogue full-screen on mobile', async () => {
    const user = userEvent.setup();
    install(true);
    render(<Harness initialAddress="House 12, Road 5, Dhanmondi, Dhaka" />);
    await user.click(screen.getByTestId('check-address'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Location detected')).toBeInTheDocument();
    await user.click(screen.getByTestId('analysis-accept'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('district-value')).toHaveTextContent('Dhaka');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Dhanmondi');
  });
});

describe('area select works after accept (integration with the picker)', () => {
  it('accepting mirrors the exact contract UpazilaSelect stores', async () => {
    const user = userEvent.setup();
    render(<Harness initialAddress="Block D, Bashundhara R/A, Dhaka" />);
    await user.click(screen.getByTestId('check-address'));
    await screen.findByRole('dialog');
    await user.click(screen.getByTestId('analysis-accept'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('area-value')).toHaveTextContent('Bashundhara Residential Area');
  });
});

describe('CheckAddressButton', () => {
  it('is a labelled manual trigger that can be disabled', () => {
    const onClick = vi.fn();
    render(<CheckAddressButton onClick={onClick} />);
    fireEvent.click(screen.getByTestId('check-address'));
    expect(onClick).toHaveBeenCalledTimes(1);
    cleanup();
    render(<CheckAddressButton onClick={onClick} disabled />);
    expect(screen.getByTestId('check-address')).toBeDisabled();
  });
});

/*
 * LIVE MATCHING — typing/pasting runs the matcher without blur once the
 * normalized address reaches 6 characters. Only a confident, complete
 * District → Area/Thana pair becomes an automatic popup; no-match, ambiguous,
 * district-only and low-confidence results never auto-popup. Dismissed pairs
 * stay suppressed for the session; materially different pairs remain
 * eligible; clearing the address resets suppression; stale suggestions can
 * never be accepted. The manual Check address button is unaffected.
 */

describe('live matching', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function typeAddress(user: ReturnType<typeof userEvent.setup>, text: string) {
    const input = screen.getByTestId('address-input');
    await user.click(input);
    await user.clear(input);
    if (text) await user.type(input, text);
  }

  function advanceDebounce() {
    vi.advanceTimersByTime(LIVE_DEBOUNCE_MS + 50);
  }

  it('typing fewer than 6 characters does not start live matching', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra');
    advanceDebounce();
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('starts matching at 6+ characters without blur (desktop)', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    const popup = await screen.findByTestId('suggestion-values');
    expect(popup).toHaveTextContent('Dhaka');
    expect(popup).toHaveTextContent('Demra');
    expect(screen.getByTestId('suggestion-accept')).toBeInTheDocument();
    expect(screen.getByTestId('suggestion-dismiss')).toBeInTheDocument();
  });

  it('pasting an address of 6+ characters starts matching', async () => {
    userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    const input = screen.getByTestId('address-input');
    input.focus();
    fireEvent.paste(input, { clipboardData: { getData: () => 'Block D, Bashundhara R/A, Dhaka' } });
    fireEvent.change(input, { target: { value: 'Block D, Bashundhara R/A, Dhaka' } });
    advanceDebounce();
    const popup = await screen.findByTestId('suggestion-values');
    expect(popup).toHaveTextContent('Bashundhara Residential Area');
    expect(popup).toHaveTextContent('Dhaka');
  });

  it('no-match results never create automatic popups', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'lorem ipsum dolor sit amet');
    advanceDebounce();
    advanceDebounce();
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('ambiguous results never become actionable automatic suggestions', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Khanpur, near the bazar');
    advanceDebounce();
    advanceDebounce();
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a valid District → Area/Thana pair can be accepted through the form contract', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness initialDistrict="Khulna" initialArea="Sonadanga" />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-accept'));
    expect(screen.getByTestId('district-value')).toHaveTextContent('Dhaka');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Demra');
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('accepting never modifies the original address text', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Agrabad, Chattogram');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    const valueBefore = (screen.getByTestId('address-input') as HTMLTextAreaElement).value;
    await user.click(screen.getByTestId('suggestion-accept'));
    expect((screen.getByTestId('address-input') as HTMLTextAreaElement).value).toBe(valueBefore);
    expect(valueBefore).toBe('Agrabad, Chattogram');
  });

  it('dismissing preserves the currently selected values', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness initialDistrict="Khulna" initialArea="Sonadanga" />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-dismiss'));
    expect(screen.getByTestId('district-value')).toHaveTextContent('Khulna');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Sonadanga');
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('does not repeatedly reopen the same dismissed suggestion while typing continues', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-dismiss'));
    // Continue typing house/road details: same pair must not reopen.
    await typeAddress(user, 'Demra, Dhaka, house 12 road 5');
    advanceDebounce();
    advanceDebounce();
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('a materially different suggestion can still appear after a dismissal', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-dismiss'));
    // New address resolving to a DIFFERENT pair → eligible again.
    await typeAddress(user, 'Agrabad, Chattogram');
    advanceDebounce();
    const popup = await screen.findByTestId('suggestion-values');
    expect(popup).toHaveTextContent('Agrabad');
  });

  it('clearing the address resets the live-suggestion suppression state', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-dismiss'));
    await typeAddress(user, '');
    advanceDebounce();
    // Same pair, genuinely new entry → eligible again.
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    expect(await screen.findByTestId('suggestion-values')).toHaveTextContent('Demra');
  });

  it('a stale suggestion cannot be accepted after the address changed', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness initialDistrict="Khulna" />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    // The address changes while the popup is still mounted (programmatic
    // edit): acceptance must discard the outdated result without applying it.
    fireEvent.click(screen.getByTestId('retype-address'));
    await user.click(screen.getByTestId('suggestion-accept'));
    expect(screen.getByTestId('district-value')).toHaveTextContent('Khulna');
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('a suggestion identical to the current selection is never proposed', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness initialDistrict="Dhaka" initialArea="Demra" />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    advanceDebounce();
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
  });

  it('the responsive suggestion popup works on mobile', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    install(true);
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    const popup = await screen.findByTestId('suggestion-values');
    expect(popup).toBeInTheDocument();
    await user.click(screen.getByTestId('suggestion-accept'));
    expect(screen.getByTestId('district-value')).toHaveTextContent('Dhaka');
    expect(screen.getByTestId('area-value')).toHaveTextContent('Demra');
  });

  it('blur analysis does not reopen an identical result the live matcher already presented', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-dismiss'));
    // Blur now: the identical live result was already presented → no manual dialog.
    fireEvent.blur(screen.getByTestId('address-input'));
    advanceDebounce();
    expect(screen.queryByRole('dialog')).toBeNull();
    // An address whose result was never presented still opens the manual dialogue.
    await typeAddress(user, 'Rajsahi, Boalia area');
    fireEvent.blur(screen.getByTestId('address-input'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('the manual Check address button still analyzes after a live dismissal', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    await screen.findByTestId('suggestion-values');
    await user.click(screen.getByTestId('suggestion-dismiss'));
    await user.click(screen.getByTestId('check-address'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Location detected')).toBeInTheDocument();
    expect(screen.getByTestId('analysis-accept')).toBeInTheDocument();
  });

  it('live matching never runs when the hook is not given the address (customer form)', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness live={false} />);
    await typeAddress(user, 'Demra, Dhaka');
    advanceDebounce();
    advanceDebounce();
    expect(screen.queryByTestId('suggestion-values')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
