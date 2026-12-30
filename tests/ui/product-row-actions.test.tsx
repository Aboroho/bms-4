import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  duplicationSource: vi.fn(),
  buildDraft: vi.fn(),
  saveDraft: vi.fn(),
  openTab: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: mocks.push, back: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { children?: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/features/catalogue/server/actions', () => ({
  getProductDuplicationSourceAction: (...a: unknown[]) => mocks.duplicationSource(...a),
}));
vi.mock('@/features/catalogue/domain/product-draft', () => ({
  buildProductDraft: (...a: unknown[]) => mocks.buildDraft(...a),
}));
vi.mock('@/features/catalogue/ui/drafts/product-draft-store', () => ({
  saveProductDraft: (...a: unknown[]) => mocks.saveDraft(...a),
}));

import { ProductRowActions } from '@/features/catalogue/ui/components/product-row-actions';
import { duplicateProductToNewTab } from '@/features/catalogue/ui/drafts/duplicate-product';

const draft = { draftId: 'draft_123' };

const renderRowActions = (props: Record<string, unknown> = {}) => {
  render(
    <ProductRowActions
      productId="p1"
      title="Leather tote"
      status="ACTIVE"
      userId="user-1"
      canCreate
      canEdit
      canArchive
      canRestore={false}
      {...props}
    />,
  );
};

beforeEach(() => {
  for (const fn of [mocks.push, mocks.duplicationSource, mocks.buildDraft, mocks.saveDraft, mocks.openTab]) fn.mockReset();
  vi.spyOn(window, 'open').mockImplementation(mocks.openTab);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('product row actions', () => {
  it('offers Edit in the card menu only when the viewer may edit, pointing at the edit form', async () => {
    const user = userEvent.setup();
    renderRowActions();
    await user.click(screen.getByRole('button', { name: /Actions for Leather tote/ }));
    const edit = await screen.findByRole('menuitem', { name: /Edit/ });
    // DropdownMenuItem asChild renders the role onto the anchor itself.
    expect(edit).toHaveAttribute('href', '/products/p1/edit');
    cleanup();

    renderRowActions({ canEdit: false });
    await user.click(screen.getByRole('button', { name: /Actions for Leather tote/ }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('menuitem', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('duplicates into a NEW tab without ever navigating the original one', async () => {
    // The tab is claimed synchronously from the click, then navigated after
    // the draft is stored — the original tab stays where it is.
    const tab = { closed: false, close: vi.fn(), location: { href: 'about:blank' } };
    mocks.openTab.mockReturnValue(tab);
    mocks.duplicationSource.mockResolvedValue({ ok: true, data: { id: 'p1' } });
    mocks.buildDraft.mockReturnValue(draft);
    mocks.saveDraft.mockResolvedValue(undefined);

    await duplicateProductToNewTab({ productId: 'p1', title: 'Leather tote', userId: 'user-1', navigate: mocks.push });

    expect(mocks.openTab).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft).toHaveBeenCalledWith(draft);
    expect(tab.location.href).toBe('/products/new?draft=draft_123');
    // The original tab never navigates to the draft form.
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('falls back to an explicit link when the browser blocked the new tab', async () => {
    const { toast } = await import('sonner');
    mocks.openTab.mockReturnValue(null); // popup blocked
    mocks.duplicationSource.mockResolvedValue({ ok: true, data: { id: 'p1' } });
    mocks.buildDraft.mockReturnValue(draft);
    mocks.saveDraft.mockResolvedValue(undefined);

    await duplicateProductToNewTab({ productId: 'p1', title: 'Leather tote', userId: 'user-1', navigate: mocks.push });

    // The draft is still stored, and navigation is offered — never automatic.
    expect(mocks.saveDraft).toHaveBeenCalledWith(draft);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining('Draft created'),
      expect.objectContaining({ action: expect.objectContaining({ label: 'Open draft form' }) }),
    );
  });

  it('closes the blank tab and keeps this page intact when the source cannot be fetched', async () => {
    const { toast } = await import('sonner');
    const tab = { closed: false, close: vi.fn(), location: { href: 'about:blank' } };
    mocks.openTab.mockReturnValue(tab);
    mocks.duplicationSource.mockResolvedValue({ ok: false, error: 'Not found.' });

    await duplicateProductToNewTab({ productId: 'p1', title: 'Leather tote', userId: 'user-1', navigate: mocks.push });

    expect(tab.close).toHaveBeenCalled();
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Not found.');
    expect(mocks.push).not.toHaveBeenCalled();
  });
});

