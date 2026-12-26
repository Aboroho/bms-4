import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FormField } from '@/components/shared/form-field';
import { DateInput } from '@/components/ui/date-input';

/*
 * Static field help moved from grey type underneath every input into a small
 * information button beside the label. These cover the behaviour the change
 * promised: the text is beside the label, it is reachable by mouse, keyboard
 * and touch, validation errors stay under their own field, and dynamic feedback
 * is never swallowed into a tooltip.
 */
describe('FormField static help tooltip', () => {
  afterEach(cleanup);

  it('puts an information button beside the label instead of text under the control', () => {
    render(
      <FormField id="weight" label="Weight" description="The actual weight of the product itself.">
        <input id="weight" />
      </FormField>,
    );

    const label = screen.getByText('Weight');
    const help = screen.getByRole('button', { name: 'About Weight' });
    // The help button sits in the same row as the label, before the control.
    expect(label.parentElement).toContainElement(help);
    // The description is no longer a paragraph rendered below the input.
    const wrapper = document.querySelector('[data-field="weight"]')!;
    const paragraphs = Array.from(wrapper.querySelectorAll('p')).map((node) => node.textContent);
    expect(paragraphs).not.toContain('The actual weight of the product itself.');
  });

  const helpField = () =>
    render(
      <FormField id="weight" label="Weight" description="The actual weight of the product itself.">
        <input id="weight" />
      </FormField>,
    );

  it('reveals the description on keyboard focus', async () => {
    helpField();
    // The trigger is a real button, so it is in the tab order and opens on focus.
    const help = screen.getByRole('button', { name: 'About Weight' });
    help.focus();
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeInTheDocument());
    expect(screen.getByRole('tooltip')).toHaveTextContent('The actual weight of the product itself.');
  });

  it('reveals the description on mouse hover', async () => {
    const user = userEvent.setup();
    helpField();
    await user.hover(screen.getByRole('button', { name: 'About Weight' }));
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeInTheDocument());
    expect(screen.getByRole('tooltip')).toHaveTextContent('The actual weight of the product itself.');
  });

  it('reveals the description on click, which is how a touch screen opens it', async () => {
    const user = userEvent.setup();
    helpField();
    const help = screen.getByRole('button', { name: 'About Weight' });
    // A phone has no hover, so tapping must open it on its own.
    await user.click(help);
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeInTheDocument());
    expect(screen.getByRole('tooltip')).toHaveTextContent('The actual weight of the product itself.');

    // Escape dismisses it, so a tooltip opened by a tap never gets stuck.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('keeps the description in the accessible tree for screen readers', () => {
    render(
      <FormField id="weight" label="Weight" description="The actual weight of the product itself.">
        <input id="weight" />
      </FormField>,
    );
    const help = screen.getByRole('button', { name: 'About Weight' });
    expect(help).toHaveAttribute('aria-describedby');
    expect(help.getAttribute('aria-describedby')).toBe('weight-help');
  });

  it('leaves no information button when a field has no static description', () => {
    render(
      <FormField id="note" label="Note">
        <input id="note" />
      </FormField>,
    );
    expect(screen.queryByRole('button', { name: /About/ })).not.toBeInTheDocument();
  });

  it('keeps validation errors below their own field, not in the tooltip', () => {
    render(
      <FormField id="weight" label="Weight" description="Static explanation." error="Enter a weight.">
        <input id="weight" />
      </FormField>,
    );
    const error = screen.getByRole('alert');
    expect(error).toHaveTextContent('Enter a weight.');
    // Rendered under the control, in the open, without opening anything.
    expect(error.closest('[data-field="weight"]')).not.toBeNull();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('keeps dynamic feedback visible under the control rather than in a tooltip', () => {
    render(
      <FormField id="phone" label="Customer phone" hint="Looking for this number…">
        <input id="phone" />
      </FormField>,
    );
    // A hint is live state, so it stays where the user can watch it change.
    expect(screen.getByText('Looking for this number…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /About/ })).not.toBeInTheDocument();
  });

  it('renders an error in preference to a hint, as before', () => {
    render(
      <FormField id="phone" label="Customer phone" hint="Looking for this number…" error="Phone is required.">
        <input id="phone" />
      </FormField>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Phone is required.');
    expect(screen.queryByText('Looking for this number…')).not.toBeInTheDocument();
  });
});

describe('DateInput', () => {
  afterEach(cleanup);

  it('shows a calendar icon inside the field, on the left, with padding to match', () => {
    render(<DateInput id="orderDate" aria-label="Order date" />);
    const input = document.querySelector('#orderDate')!;
    expect(input).toHaveAttribute('type', 'date');
    // A real button sits inside the same wrapper, before the input, carrying
    // the icon — visible, positioned, and separately labelled.
    const wrapper = input.parentElement!;
    const button = wrapper.querySelector('button');
    const icon = wrapper.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(wrapper.firstElementChild).toBe(button);
    expect(button).toHaveAttribute('aria-label', 'Open calendar');
    expect(button).toHaveClass('absolute', 'left-1');
    expect(button).toContainElement(icon!);
    // The value text is padded clear of the button.
    expect(input).toHaveClass('pl-10', 'date-input');
  });

  it('opens the native picker from the calendar button via showPicker()', () => {
    render(<DateInput id="orderDate" aria-label="Order date" />);
    const input = document.querySelector('#orderDate') as HTMLInputElement;
    const showPicker = vi.fn();
    Object.defineProperty(input, 'showPicker', { value: showPicker, configurable: true });
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    expect(showPicker).toHaveBeenCalledTimes(1);
  });

  it('falls back to focusing the input when showPicker() is unavailable', () => {
    render(<DateInput id="orderDate" aria-label="Order date" />);
    const input = document.querySelector('#orderDate') as HTMLInputElement;
    // jsdom has no showPicker; the button must still land the user in the
    // native editor instead of doing nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    expect(document.activeElement).toBe(input);
  });

  it('keeps the native date input interaction accessible and usable', () => {
    render(<DateInput id="holdUntil" aria-label="Hold until" min="2026-12-20" />);
    const input = document.querySelector('#holdUntil') as HTMLInputElement;
    // Still a real native date input: keyboard entry, min and accessible name.
    expect(input.type).toBe('date');
    expect(input).toHaveAttribute('min', '2026-12-20');
    expect(screen.getByLabelText('Hold until')).toBe(input);
    fireEvent.change(input, { target: { value: '2026-12-24' } });
    expect(input.value).toBe('2026-12-24');
    // The decorative icon is hidden from assistive technology.
    expect(input.parentElement!.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});
