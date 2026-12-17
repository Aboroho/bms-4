import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTable, type Column } from '@/components/shared/data-table-shell';

type Row = { id: string; code: string; email: string; status: string };

const longCode = 'ORDER-2026-EXTRA-LONG-REFERENCE-0123456789';
const longEmail = 'operations-team-with-a-very-long-address@example.invalid';
const row: Row = { id: 'row-1', code: longCode, email: longEmail, status: 'Open' };

const columns: Column<Row>[] = [
  {
    key: 'select',
    header: <span className="sr-only">Select</span>,
    cell: (entry) => <input type="checkbox" aria-label={`Select ${entry.code}`} className="size-4" />,
  },
  {
    key: 'code',
    header: 'Record',
    cell: (entry) => <span className="truncate font-mono">{entry.code}</span>,
  },
  {
    key: 'email',
    header: 'Contact email',
    hideOnMobile: true,
    cell: (entry) => <span className="truncate">{entry.email}</span>,
  },
  { key: 'status', header: 'Status', cell: (entry) => entry.status },
];

afterEach(() => cleanup());

describe('mobile data cards', () => {
  it('keeps selection beside a custom mobile card renderer', () => {
    render(
      <DataTable
        columns={columns}
        rows={[row]}
        getRowKey={(entry) => entry.id}
        emptyTitle="No records"
        mobileCard={(entry) => <p>{entry.code}</p>}
      />,
    );

    const checkboxes = screen.getAllByRole('checkbox', { name: `Select ${longCode}` });
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[1].closest('label')).toHaveClass('size-11');
    expect(screen.getAllByText(longCode)).toHaveLength(2);
  });

  it('can suppress selection controls on mobile while retaining desktop selection', () => {
    render(
      <DataTable
        columns={columns}
        rows={[row]}
        getRowKey={(entry) => entry.id}
        emptyTitle="No records"
        hideSelectionOnMobile
        mobileCard={(entry) => <p>{entry.code}</p>}
      />,
    );

    expect(screen.getAllByRole('checkbox', { name: `Select ${longCode}` })).toHaveLength(1);
  });

  it('keeps a selection control separate from implicit row navigation', () => {
    render(
      <DataTable
        columns={columns}
        rows={[row]}
        getRowKey={(entry) => entry.id}
        getRowHref={(entry) => `/records/${entry.id}`}
        emptyTitle="No records"
      />,
    );

    expect(screen.queryAllByRole('link')).toHaveLength(0);
    for (const code of screen.getAllByText(longCode)) expect(code.closest('a')).toBeNull();
  });

  it('does not wrap an interactive cell link in the row navigation link', () => {
    const interactiveColumns: Column<Row>[] = [
      columns[0],
      {
        ...columns[1],
        interactive: true,
        cell: (entry) => <a href={`/records/${entry.id}`}>{entry.code}</a>,
      },
      ...columns.slice(2),
    ];
    render(
      <DataTable
        columns={interactiveColumns}
        rows={[row]}
        getRowKey={(entry) => entry.id}
        getRowHref={(entry) => `/records/${entry.id}`}
        emptyTitle="No records"
      />,
    );

    const links = screen.getAllByRole('link', { name: longCode });
    expect(links).toHaveLength(2); // desktop cell and mobile card cell, not two nested anchors
    expect(links[1].parentElement?.closest('a')).toBeNull();
  });

  it('keeps row selection reachable and puts full hidden values behind a disclosure', async () => {
    const user = userEvent.setup();
    render(
      <DataTable
        columns={columns}
        rows={[row]}
        getRowKey={(entry) => entry.id}
        emptyTitle="No records"
      />,
    );

    const checkboxes = screen.getAllByRole('checkbox', { name: `Select ${longCode}` });
    expect(checkboxes).toHaveLength(2); // desktop table plus the phone card
    const mobileCheckbox = checkboxes[1];
    expect(mobileCheckbox.closest('label')).toHaveClass('size-11');
    await user.click(mobileCheckbox);
    expect(mobileCheckbox).toBeChecked();

    const disclosure = screen.getByRole('button', { name: 'More details' });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');

    const card = disclosure.parentElement;
    const cardSections = [...(card?.querySelectorAll('.mobile-data-card') ?? [])];
    expect(cardSections.some((section) => section.textContent?.includes(longEmail))).toBe(true);
    expect(card?.textContent).toContain(longCode);
  });
});
