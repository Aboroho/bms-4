import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CatalogueSettings } from '@/features/settings/ui/components/catalogue/catalogue-settings';
import type { CatalogueAttribute, CatalogueBrand, CatalogueCategory } from '@/features/settings/ui/components/catalogue/catalogue-model';

const tabNav = vi.hoisted(() => ({ search: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/catalogue/setting',
  // Stable instance (like Next's), so the optimistic section switch survives.
  useSearchParams: () => tabNav.search,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/settings/server/actions', () => ({
  createCategoryAction: vi.fn(async () => ({ ok: true, data: { id: 'new', name: 'New' } })),
  renameCategoryAction: vi.fn(async () => ({ ok: true, data: {} })),
  toggleCategoryAction: vi.fn(async () => ({ ok: true, data: {} })),
  moveCategoryAction: vi.fn(async () => ({ ok: true, data: {} })),
  deleteCategoryAction: vi.fn(async () => ({ ok: true, data: {} })),
  createBrandAction: vi.fn(async () => ({ ok: true, data: { id: 'new', name: 'New' } })),
  renameBrandAction: vi.fn(async () => ({ ok: true, data: {} })),
  toggleBrandAction: vi.fn(async () => ({ ok: true, data: {} })),
  deleteBrandAction: vi.fn(async () => ({ ok: true, data: {} })),
  createAttributeAction: vi.fn(async () => ({ ok: true, data: { id: 'new', name: 'New' } })),
  renameAttributeAction: vi.fn(async () => ({ ok: true, data: {} })),
  toggleAttributeAction: vi.fn(async () => ({ ok: true, data: {} })),
  setAttributeImageSupportAction: vi.fn(async () => ({ ok: true, data: {} })),
  deleteAttributeAction: vi.fn(async () => ({ ok: true, data: {} })),
  addAttributeValueAction: vi.fn(async () => ({ ok: true, data: { value: 'New', propagatedTo: 1 } })),
  renameAttributeValueAction: vi.fn(async () => ({ ok: true, data: {} })),
  toggleAttributeValueAction: vi.fn(async () => ({ ok: true, data: {} })),
  restoreAttributeValueAction: vi.fn(async () => ({ ok: true, data: {} })),
  deleteAttributeValueAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

const categories: CatalogueCategory[] = [
  { id: 'c1', name: 'Footwear', isActive: true, parentId: null, _count: { products: 0, children: 1 } },
  { id: 'c2', name: 'Sandals', isActive: true, parentId: 'c1', _count: { products: 2, children: 0 } },
  { id: 'c3', name: 'Bags', isActive: false, parentId: null, _count: { products: 0, children: 0 } },
];
const brands: CatalogueBrand[] = [{ id: 'b1', name: 'Apex', isActive: true, _count: { products: 3 } }];
const attributes: CatalogueAttribute[] = [
  {
    id: 'a1',
    name: 'Size',
    isActive: true,
    supportsImages: false,
    _count: { productAttributes: 1 },
    values: [
      { id: 'v1', value: '42', isActive: true, _count: { variants: 2, productAttributeValues: 3 } },
      { id: 'v2', value: '43', isActive: false, _count: { variants: 0, productAttributeValues: 2 } },
    ],
  },
];

function renderSettings(canManage = true) {
  return render(<CatalogueSettings categories={categories} brands={brands} attributes={attributes} canManage={canManage} />);
}

afterEach(() => cleanup());

describe('catalogue settings screen', () => {
  it('shows the three tabs and switches between them', async () => {
    const user = userEvent.setup();
    renderSettings();
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent?.trim());
    expect(tabs).toEqual(['Categories', 'Brands', 'Attributes']);
    const categoryTree = screen.getByRole('list', { name: 'Category tree' });
    expect(within(categoryTree).getByText('Footwear')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Brands' }));
    expect(await screen.findByText('Apex')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Attributes' }));
    const attributeList = await screen.findByRole('list', { name: 'Size values' });
    expect(within(attributeList).getByText('42')).toBeInTheDocument();
  });

  it('renders categories as an indented parent/child tree that expands and collapses', async () => {
    const user = userEvent.setup();
    renderSettings();
    const tree = screen.getByRole('list', { name: 'Category tree' });
    const rows = within(tree).getAllByRole('listitem');
    // Depth-first, alphabetical, with indentation: Bags(0) → Footwear(0) → Sandals(1).
    expect(rows.map((row) => row.getAttribute('data-category-depth'))).toEqual(['0', '0', '1']);
    const sandals = within(tree).getByText('Sandals').closest('[data-category-depth]');
    const indent = (sandals as HTMLElement).firstElementChild as HTMLElement;
    expect(indent.style.paddingLeft).toBe('1.25rem');
    // Collapsing Footwear hides its child without hiding the parent.
    await user.click(screen.getByRole('button', { name: 'Collapse Footwear' }));
    expect(within(tree).queryByText('Sandals')).not.toBeInTheDocument();
    expect(within(tree).getByText('Footwear')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Expand Footwear' }));
    expect(within(tree).getByText('Sandals')).toBeInTheDocument();
  });

  it('keeps every row action inside the three-dot menu, never directly on the row', async () => {
    const user = userEvent.setup();
    renderSettings();
    // No bare Rename/Delete buttons on rows.
    expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actions for Sandals' }));
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem').map((item) => item.textContent?.trim());
    expect(items).toEqual(['Rename', 'Hide', 'Add child category', 'Move to another parent…', 'Delete']);
  });

  it('offers Restore for a hidden record inside its menu', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Actions for Bags' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent?.trim())).toContain('Restore');
  });

  it('moves a category through a selector that excludes itself and its descendants', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Actions for Footwear' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Move to another parent…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'New parent category' }));
    const options = (await screen.findAllByRole('option')).map((option) => option.textContent?.trim());
    expect(options).toContain('Top level (no parent)');
    expect(options).toContain('Bags');
    expect(options).not.toContain('Footwear');
    expect(options).not.toContain('Sandals');
  });

  it('adds a child category through the row menu', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('button', { name: 'Actions for Footwear' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add child category' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Add child of “Footwear”/)).toBeInTheDocument();
  });

  it('renders attribute values as a list — not chips — each with its own action menu', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('tab', { name: 'Attributes' }));
    const list = await screen.findByRole('list', { name: 'Size values' });
    const values = within(list).getAllByRole('listitem');
    expect(values).toHaveLength(2);
    expect(values[0]).toHaveAttribute('data-attribute-value', '42');
    // Per-value menu: Edit, Hide/Restore, Delete.
    await user.click(screen.getByRole('button', { name: 'Actions for value 42' }));
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual(['Edit', 'Hide', 'Delete']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Actions for value 43' }));
    menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual(['Edit', 'Restore', 'Delete']);
  });

  it('blocks value deletion only when variants exist, and says option links will be removed otherwise', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.click(screen.getByRole('tab', { name: 'Attributes' }));

    // Value 42: variants are built from it → blocked in the confirm dialog.
    await user.click(await screen.findByRole('button', { name: 'Actions for value 42' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Cannot delete: 2 product variant\(s\) are built from it/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // Value 43: only propagated option links → deletable, with an explicit note.
    await user.click(screen.getByRole('button', { name: 'Actions for value 43' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/Cannot delete/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/2 automatically propagated product option link\(s\) will be removed/)).toBeInTheDocument();
    // The typed-confirmation safeguard still gates the button.
    const confirm = within(dialog).getByRole('textbox', { name: 'Type the name to confirm' });
    expect(within(dialog).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    await user.type(confirm, '43');
    expect(within(dialog).getByRole('button', { name: 'Delete permanently' })).toBeEnabled();
  });

  it('shows no action menus or create forms to a user without manage permissions', async () => {
    const user = userEvent.setup();
    renderSettings(false);
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add category/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Attributes' }));
    expect(await screen.findByRole('list', { name: 'Size values' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Actions for value/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add attribute/ })).not.toBeInTheDocument();
  });
});
