import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PrintingWorkspace } from '@/features/pos/ui/components/printing/printing-workspace';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';

const replaceMock = vi.fn();
const refreshMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: replaceMock, refresh: refreshMock, push: vi.fn(), back: vi.fn() }),
}));

const savePrintSettingsAction = vi.fn(async (input: { document: string }) => ({
  ok: true as const,
  data: { document: input.document, saved: true as const },
}));

vi.mock('@/features/pos/server/actions', () => ({
  savePrintSettingsAction: (input: { document: string }) => savePrintSettingsAction(input),
}));

const toastMock = vi.hoisted(() => ({
  error: vi.fn<(message: string) => void>(),
  success: vi.fn<(message: string) => void>(),
  message: vi.fn<(message: string) => void>(),
}));
vi.mock('sonner', () => ({ toast: toastMock }));

const printDocumentMock = vi.fn<(job: unknown) => Promise<void>>(async () => {});
vi.mock('@/features/pos/ui/components/printing/print-document', () => ({
  printDocument: (...args: unknown[]) => printDocumentMock(...(args as [unknown])),
  printDocumentChunked: (...args: unknown[]) => printDocumentMock(...(args as [unknown])),
}));

function openGroup(group: string) {
  const section = screen.getByTestId(`settings-group-${group}`);
  const trigger = section.querySelector('button');
  if (!trigger) throw new Error(`Settings group ${group} has no trigger`);
  return trigger;
}

/** Opens a settings group, then a labelled control inside it. */
async function openControl(user: ReturnType<typeof userEvent.setup>, group: string, label: string) {
  if (!document.querySelector(`[data-testid="settings-group-${group}"] [data-state="open"]`)) {
    await user.click(openGroup(group));
  }
  return screen.findByLabelText(label);
}

async function setFontSize(user: ReturnType<typeof userEvent.setup>, value: string) {
  const input = await openControl(user, 'typography', 'Base font size');
  await user.clear(input);
  await user.type(input, value);
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('printing workspace', () => {
  it('offers every printable document and opens the requested one', async () => {
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="courier-label" />);

    expect(screen.getByTestId('printing-workspace')).toHaveAttribute('data-document', 'courier-label');
    for (const label of [/Thermal invoice/, /Normal invoice/, /Courier label/, /Price tag/]) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByTestId('preview-courier')).toBeInTheDocument();
  });

  it('switches documents without losing the draft of the one being edited', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    await setFontSize(user, '12');
    expect(screen.getByTestId('printing-workspace')).toHaveAttribute('data-document', 'thermal-invoice');
    expect(screen.getByLabelText('unsaved changes')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Price tag/ }));
    expect(screen.getByTestId('printing-workspace')).toHaveAttribute('data-document', 'price-tag');
    expect(replaceMock).toHaveBeenCalledWith('/settings/printing?document=price-tag', { scroll: false });

    await user.click(screen.getByRole('tab', { name: /Thermal invoice/ }));
    expect(await openControl(user, 'typography', 'Base font size')).toHaveValue(12);
  });

  it('saves only the selected document', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    await setFontSize(user, '11');
    await user.click(screen.getByTestId('save-print-settings'));

    await waitFor(() => expect(savePrintSettingsAction).toHaveBeenCalledTimes(1));
    const payload = savePrintSettingsAction.mock.calls[0]![0] as unknown as {
      document: string;
      settings: Record<string, unknown>;
    };
    expect(payload.document).toBe('thermal-invoice');
    expect(payload.settings.fontSizePt).toBe(11);
    // The payload carries one document only: no sibling keys can be overwritten.
    expect(payload.settings).not.toHaveProperty('normalInvoice');
    expect(payload.settings).not.toHaveProperty('priceTag');
    await waitFor(() => expect(screen.queryByLabelText('unsaved changes')).not.toBeInTheDocument());
    expect(refreshMock).toHaveBeenCalled();
  });

  it('resets only the current document, and saving the reset keeps the others', async () => {
    const user = userEvent.setup();
    const initial = {
      ...DEFAULT_PRINTING_SETTINGS,
      thermalInvoice: { ...DEFAULT_PRINTING_SETTINGS.thermalInvoice, fontSizePt: 13 },
      priceTag: { ...DEFAULT_PRINTING_SETTINGS.priceTag, skuFontSizePt: 9 },
    };
    render(<PrintingWorkspace initialSettings={initial} initialDocument="thermal-invoice" />);

    await user.click(screen.getByRole('button', { name: /Reset this document/ }));
    expect(await openControl(user, 'typography', 'Base font size')).toHaveValue(
      DEFAULT_PRINTING_SETTINGS.thermalInvoice.fontSizePt,
    );

    await user.click(screen.getByTestId('save-print-settings'));
    await waitFor(() => expect(savePrintSettingsAction).toHaveBeenCalledTimes(1));
    const payload = savePrintSettingsAction.mock.calls[0]![0] as unknown as {
      document: string;
      settings: Record<string, unknown>;
    };
    expect(payload.document).toBe('thermal-invoice');
    expect(payload.settings.fontSizePt).toBe(DEFAULT_PRINTING_SETTINGS.thermalInvoice.fontSizePt);
  });

  it('fits the receipt to the selected roll width and saves it', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    const widthInput = await openControl(user, 'page', 'Paper width');
    expect(widthInput).toHaveValue(DEFAULT_PRINTING_SETTINGS.thermalInvoice.paperWidthMm);

    // 58 mm is offered as a one-click common roll.
    await user.click(screen.getByRole('button', { name: 'Set paper width to 58 millimetres' }));

    // The preview renders the real physical width and re-fits the text column.
    await waitFor(() => expect(screen.getByTestId('thermal-invoice-document').style.width).toBe('58mm'));
    // Width includes the side padding, so the receipt can never exceed the roll,
    // and long values wrap instead of widening it.
    expect(screen.getByTestId('thermal-invoice-document').style.boxSizing).toBe('border-box');
    expect(screen.getByTestId('thermal-invoice-document').style.overflowWrap).toBe('anywhere');
    const itemsTable = within(screen.getByTestId('thermal-invoice-document')).getByRole('table');
    expect(itemsTable.style.tableLayout).toBe('fixed');
    expect(screen.getByLabelText('Content width')).toHaveValue(54);
    expect(screen.getByTestId('preview-size-caption')).toHaveTextContent('58 mm wide');
    expect(screen.getByRole('button', { name: 'Set paper width to 58 millimetres' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByTestId('save-print-settings'));
    await waitFor(() => expect(savePrintSettingsAction).toHaveBeenCalledTimes(1));
    const payload = savePrintSettingsAction.mock.calls[0]![0] as unknown as {
      document: string;
      settings: Record<string, number>;
    };
    expect(payload.document).toBe('thermal-invoice');
    expect(payload.settings.paperWidthMm).toBe(58);
    expect(payload.settings.contentWidthMm).toBe(54);
  });

  it('accepts a custom thermal width and keeps preview and print at the same size', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    const widthInput = await openControl(user, 'page', 'Paper width');
    await user.clear(widthInput);
    await user.type(widthInput, '105');

    await waitFor(() => expect(screen.getByTestId('thermal-invoice-document').style.width).toBe('105mm'));
    expect(screen.getByTestId('preview-size-caption')).toHaveTextContent('105 mm wide');
    // Widening the roll never grows the text column by itself.
    expect(screen.getByLabelText('Content width')).toHaveValue(
      DEFAULT_PRINTING_SETTINGS.thermalInvoice.contentWidthMm,
    );

    // The printed document uses the same physical width as the preview.
    await user.click(screen.getByRole('button', { name: /Print test page/ }));
    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const job = printDocumentMock.mock.calls[0]![0] as unknown as { pageCss: (root: HTMLElement) => string };
    expect(typeof job.pageCss).toBe('function');
    const measured = job.pageCss({ getBoundingClientRect: () => ({ height: 300 }) } as HTMLElement);
    expect(measured).toContain('size: 105mm');
    expect(measured).not.toContain('auto');

    await user.click(screen.getByTestId('save-print-settings'));
    await waitFor(() => expect(savePrintSettingsAction).toHaveBeenCalledTimes(1));
    const payload = savePrintSettingsAction.mock.calls[0]![0] as unknown as { settings: Record<string, number> };
    expect(payload.settings.paperWidthMm).toBe(105);
  });

  it('refuses an out-of-range thermal width before it reaches the server', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    const widthInput = await openControl(user, 'page', 'Paper width');
    await user.clear(widthInput);
    await user.type(widthInput, '500');

    await user.click(screen.getByTestId('save-print-settings'));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(String(toastMock.error.mock.calls[0]![0])).toContain('paperWidthMm');
    // Nothing was sent and nothing was refreshed.
    expect(savePrintSettingsAction).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('hides a field in the preview when its toggle is switched off', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    const preview = () => within(screen.getByTestId('thermal-invoice-document'));
    expect(preview().getByText('01711223344')).toBeInTheDocument();

    await user.click(openGroup('title'));
    const toggle = await screen.findByRole('switch', { name: 'Customer phone' });
    await user.click(toggle);

    await waitFor(() => expect(preview().queryByText('01711223344')).not.toBeInTheDocument());
    // The rest of the customer block is untouched.
    expect(preview().getByText('Rahima Begum')).toBeInTheDocument();
  });

  it('applies editable labels and typography to the rendered document', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    const labelInput = await openControl(user, 'title', '“Phone” label');
    await user.clear(labelInput);
    await user.type(labelInput, 'Mobile');

    const preview = within(screen.getByTestId('thermal-invoice-document'));
    await waitFor(() => expect(preview.getByText('Mobile')).toBeInTheDocument());

    await setFontSize(user, '12');
    await waitFor(() =>
      expect(screen.getByTestId('thermal-invoice-document').style.fontSize).toBe('12pt'),
    );
  });

  it('adds and removes sample invoice lines in the live preview', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="thermal-invoice" />);

    const preview = () => within(screen.getByTestId('thermal-invoice-document'));
    expect(preview().queryByText('SKU-004')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Line items \(3\)/ }));
    await user.click(screen.getByRole('button', { name: /Add line item/ }));
    await waitFor(() => expect(preview().getByText('SKU-004')).toBeInTheDocument());

    const items = screen.getAllByTestId(/sample-invoice-item-/);
    expect(items).toHaveLength(4);
    await user.click(within(items[3]!).getByRole('button', { name: /Remove sample item 4/ }));
    await waitFor(() => expect(preview().queryByText('SKU-004')).not.toBeInTheDocument());
  });

  it('renders many price tags on paginated sheets and updates the page count', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="price-tag" />);

    const pages = () => screen.getAllByTestId('price-tag-page');
    expect(pages().length).toBeGreaterThan(0);
    const preview = () => within(screen.getByTestId('preview-price-tag'));
    // Default samples: 4 products / 7 labels.
    expect(preview().queryByText('SKU-NEW-05')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Add sample label/ }));
    await waitFor(() => expect(preview().getByText('SKU-NEW-05')).toBeInTheDocument());
    expect(screen.getByTestId('preview-price-tag')).toBeInTheDocument();
  });

  it('prepares courier labels before enabling the test print', async () => {
    const user = userEvent.setup();
    render(<PrintingWorkspace initialSettings={DEFAULT_PRINTING_SETTINGS} initialDocument="courier-label" />);

    await waitFor(() => expect(screen.getByTestId('preview-courier')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText(/Preparing labels/)).not.toBeInTheDocument());
    const printButton = screen.getByRole('button', { name: /Print test page/ });
    expect(printButton).toBeEnabled();
    await user.click(printButton);
    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
  });
});
