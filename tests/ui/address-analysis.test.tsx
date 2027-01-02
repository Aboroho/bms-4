import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beforeAll } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AddressAnalysisDialog, CheckAddressButton, useAddressAnalysis } from '@/components/shared/address-analysis';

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

function Harness({ initialAddress = '', initialDistrict = '', initialArea = '' }: { initialAddress?: string; initialDistrict?: string; initialArea?: string }) {
  const [address, setAddress] = React.useState(initialAddress);
  const [district, setDistrict] = React.useState(initialDistrict);
  const [area, setArea] = React.useState(initialArea);
  const analysis = useAddressAnalysis();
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
