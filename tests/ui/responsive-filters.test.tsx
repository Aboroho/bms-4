import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';

afterEach(() => cleanup());

function setMobileViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).matchMedia = (query: string) => ({
    matches: query === '(max-width: 767px)' && width <= 767,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

describe('responsive list filters', () => {
  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('keeps search and the filter trigger in one control row at %ipx by %ipx', async (width, height) => {
    setMobileViewport(width, height);
    const user = userEvent.setup();
    render(
      <ResponsiveFilters
        defaultHeight={0.62}
        action="/records"
        activeCount={2}
        clearHref="/records"
        title="Filter records"
        search={
          <form method="get" action="/records" className="flex w-full items-center gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="record-search" className="sr-only">Search records</label>
              <input id="record-search" name="q" placeholder="Name or reference" />
            </div>
            <button type="submit">Search</button>
          </form>
        }
      >
        <FilterField label="Status">
          <select id="record-status" name="status" defaultValue="OPEN">
            <option value="OPEN">Open</option>
            <option value="CLOSED">Closed</option>
          </select>
        </FilterField>
      </ResponsiveFilters>,
    );

    const trigger = await screen.findByRole('button', { name: 'Filters, 2 active' });
    expect(trigger).toHaveClass('h-11', 'w-11');
    expect(screen.getByRole('textbox', { name: 'Search records' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();

    await user.click(trigger);
    const drawer = await screen.findByRole('dialog');
    expect(screen.getByRole('heading', { name: 'Filter records' })).toBeInTheDocument();
    expect(drawer).toHaveAttribute('data-draggable-bottom-sheet');
    expect(drawer).toHaveAttribute('data-vaul-snap-points', 'false');

    const scroll = drawer.querySelector('[data-draggable-bottom-sheet-scroll]');
    expect(scroll).toHaveClass('draggable-bottom-sheet-scroll', 'overflow-y-auto');
    expect(scroll).toHaveClass('pb-[max(1.25rem,env(safe-area-inset-bottom))]');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('OPEN');
    expect(scroll).toContainElement(screen.getByRole('link', { name: 'Reset filters' }));
    expect(scroll).toContainElement(screen.getByRole('button', { name: 'Apply filters' }));

    const handle = screen.getByRole('button', { name: 'Expand bottom sheet' });
    handle.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('button', { name: 'Collapse bottom sheet' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps drawer filter fields and actions in the same GET form', async () => {
    setMobileViewport(390, 844);
    const user = userEvent.setup();
    render(
      <ResponsiveFilters defaultHeight={0.62} action="/records" title="Filter records" search={<input name="q" aria-label="Search records" />}>
        <FilterField label="Status">
          <select id="record-status" name="status" defaultValue="OPEN"><option value="OPEN">Open</option></select>
        </FilterField>
      </ResponsiveFilters>,
    );

    await user.click(await screen.findByRole('button', { name: 'Filters' }));
    const submit = await screen.findByRole('button', { name: 'Apply filters' });
    const form = submit.closest('form');
    expect(form).toHaveAttribute('method', 'get');
    expect(form).toHaveAttribute('action', '/records');
    expect(form).toContainElement(screen.getByRole('combobox', { name: 'Status' }));
    expect(form).toContainElement(screen.getByRole('link', { name: 'Reset filters' }));
  });
});
