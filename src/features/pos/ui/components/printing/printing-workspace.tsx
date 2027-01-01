'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Printer, RotateCcw, Save, TriangleAlert, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { savePrintSettingsAction } from '@/features/pos/server/actions';
import {
  PRINT_DOCUMENTS,
  PRINT_DOCUMENT_LABELS,
  defaultPrintDocumentSettings,
  formatPrintSettingsIssues,
  getPrintDocument,
  mergePrintDocument,
  savePrintDocumentSettingsSchema,
  type PrintDocumentId,
  type PrintDocumentSettingsMap,
  type PrintingSettings,
} from '@/features/pos/schemas/printing-settings.schema';
import {
  courierPageSize,
  normalPageSize,
  pageSizeCaption,
  labelSheetPageSize,
  printPageCss,
  thermalPageSize,
  thermalPrintPageCss,
} from '@/features/pos/domain/print-documents';
import { ThermalInvoiceDocument } from '@/features/pos/ui/components/print-documents/thermal-invoice-document';
import { NormalInvoiceDocument } from '@/features/pos/ui/components/print-documents/normal-invoice-document';
import { CourierLabelSheet, printCourierLabelJob, useCourierLabelPreparation } from '@/features/pos/ui/components/print-documents/courier-label-document';
import { PriceTagSheetPages, expandPriceTagLabels } from '@/features/pos/ui/components/print-documents/price-tag-document';
import { TextRowSheetPages, expandTextRowLabels } from '@/features/pos/ui/components/print-documents/text-rows-document';
import { setQueryParam, urlWithQuery } from '@/lib/url-params';
import { printDocument } from './print-document';
import { PreviewFrame } from './preview-frame';
import { ThermalInvoicePanel } from './thermal-invoice-panel';
import { NormalInvoicePanel } from './normal-invoice-panel';
import { CourierLabelPanel } from './courier-label-panel';
import { PriceTagPanel } from './price-tag-panel';
import { RackLabelPanel, VariantLabelPanel } from './text-row-panels';
import { SampleInvoiceEditor } from './sample-invoice-editor';
import { SampleCourierEditor } from './sample-courier-editor';
import { SamplePriceTagEditor } from './sample-price-tag-editor';
import { SampleTextRowEditor } from './sample-text-row-editor';
import {
  DEFAULT_COURIER_SAMPLE,
  DEFAULT_INVOICE_SAMPLE,
  LONG_INVOICE_SAMPLE,
  courierSampleToPrintRow,
  defaultPriceTagSamples,
  defaultTextRowSamples,
  invoiceSampleToViewModel,
  type CourierSampleData,
  type InvoiceSampleData,
  type PriceTagSample,
  type TextRowSample,
} from './sample-data';

const MAX_PREVIEW_LABELS = 24;

function isPrintDocumentId(value: string): value is PrintDocumentId {
  return (PRINT_DOCUMENTS as readonly string[]).includes(value);
}

/**
 * One workspace for every printable document.
 *
 * The left column is the selected document's own controls; the right column is
 * the same renderer the print route and the print document use, driven by
 * editable sample data. Nothing is saved until Save is pressed, and Save only
 * writes the selected document.
 */
export function PrintingWorkspace({
  initialSettings,
  initialDocument,
}: {
  initialSettings: PrintingSettings;
  initialDocument: PrintDocumentId;
}) {
  const router = useRouter();
  const [document, setDocument] = React.useState<PrintDocumentId>(initialDocument);
  const [saved, setSaved] = React.useState<PrintingSettings>(initialSettings);
  const [drafts, setDrafts] = React.useState<PrintingSettings>(initialSettings);
  const [pending, setPending] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);

  const [invoiceSample, setInvoiceSample] = React.useState<InvoiceSampleData>(DEFAULT_INVOICE_SAMPLE);
  const [courierSample, setCourierSample] = React.useState<CourierSampleData>(DEFAULT_COURIER_SAMPLE);
  const [priceTagSamples, setPriceTagSamples] = React.useState<PriceTagSample[]>(defaultPriceTagSamples);
  const [rackSamples, setRackSamples] = React.useState<TextRowSample[]>(() => defaultTextRowSamples(1));
  const [variantSamples, setVariantSamples] = React.useState<TextRowSample[]>(() => defaultTextRowSamples(2));

  const dirty = JSON.stringify(getPrintDocument(drafts, document)) !== JSON.stringify(getPrintDocument(saved, document));

  const selectDocument = (next: string) => {
    if (!isPrintDocumentId(next)) return;
    setDocument(next);
    // The selected document is view state: replace the entry (never push) and
    // keep every other query parameter instead of overwriting the whole
    // query string.
    const search = setQueryParam(new URLSearchParams(window.location.search), 'document', next);
    router.replace(urlWithQuery('/settings/printing', search), { scroll: false });
  };

  const patch = React.useCallback(
    <Id extends PrintDocumentId>(id: Id, value: Partial<PrintDocumentSettingsMap[Id]>) => {
      setDrafts((current) => mergePrintDocument(current, id, { ...getPrintDocument(current, id), ...value }));
    },
    [],
  );

  const save = async () => {
    // Client-side validation with the same schema the server enforces: an
    // out-of-range paper width (or any other invalid value) never leaves the
    // browser, and the message names the offending field.
    const parsed = savePrintDocumentSettingsSchema.safeParse({
      document,
      settings: getPrintDocument(drafts, document),
    });
    if (!parsed.success) {
      toast.error(formatPrintSettingsIssues(parsed.error));
      return;
    }
    setPending(true);
    const result = await savePrintSettingsAction(parsed.data);
    setPending(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setSaved((current) => mergePrintDocument(current, document, getPrintDocument(drafts, document)));
    toast.success(`${PRINT_DOCUMENT_LABELS[document]} settings saved.`);
    router.refresh();
  };

  const resetDocument = () => {
    setDrafts((current) => mergePrintDocument(current, document, defaultPrintDocumentSettings(document)));
    toast.message(`${PRINT_DOCUMENT_LABELS[document]} reset to defaults. Save to keep it; the other documents are untouched.`);
  };

  const revertDocument = () => {
    setDrafts((current) => mergePrintDocument(current, document, getPrintDocument(saved, document)));
  };

  // Sample documents. All three are cheap; the courier label is the only one
  // whose preparation is chunked, and it is memoised by the hook.
  const invoice = React.useMemo(() => invoiceSampleToViewModel(invoiceSample), [invoiceSample]);
  const courierOrders = React.useMemo(
    () => courierSample.orders.map((order) => courierSampleToPrintRow(order, drafts.courierLabel.brandName)),
    [courierSample, drafts.courierLabel.brandName],
  );
  const courierPreparation = useCourierLabelPreparation(courierOrders, drafts.courierLabel);
  const priceTagLabels = React.useMemo(() => expandPriceTagLabels(priceTagSamples), [priceTagSamples]);
  const rackLabelSamples = React.useMemo(() => expandTextRowLabels(rackSamples), [rackSamples]);
  const variantLabelSamples = React.useMemo(() => expandTextRowLabels(variantSamples), [variantSamples]);

  const printTestPage = async () => {
    setPrinting(true);
    try {
      if (document === 'thermal-invoice') {
        await printDocument({
          node: <ThermalInvoiceDocument invoice={invoice} settings={drafts.thermalInvoice} />,
          title: 'Thermal invoice test',
          // A receipt roll has no fixed length: the page is measured from the
          // rendered receipt so the printed width is exactly the roll width.
          pageCss: (root: HTMLElement) => thermalPrintPageCss(drafts.thermalInvoice, root.getBoundingClientRect().height),
        });
      } else if (document === 'normal-invoice') {
        await printDocument({
          node: <NormalInvoiceDocument invoice={invoice} settings={drafts.normalInvoice} />,
          title: 'Normal invoice test',
          pageCss: printPageCss('normal-invoice', drafts.normalInvoice),
        });
      } else if (document === 'courier-label') {
        if (!courierPreparation.ready) {
          toast.error('The labels are still being prepared.');
          return;
        }
        // The ONE shared courier-label print path — identical to single-order,
        // bulk and print-all. The test prints every sample page in full.
        await printCourierLabelJob({
          labels: courierPreparation.labels,
          settings: drafts.courierLabel,
          title: 'Courier label test',
        });
      } else if (document === 'rack-label') {
        await printDocument({
          node: <TextRowSheetPages document="rack-label" labels={rackLabelSamples} settings={drafts.rackLabel} rowFormats={[drafts.rackLabel.row]} />,
          title: 'Rack label test',
          pageCss: printPageCss('rack-label', drafts.rackLabel),
        });
      } else if (document === 'variant-label') {
        await printDocument({
          node: <TextRowSheetPages document="variant-label" labels={variantLabelSamples} settings={drafts.variantLabel} rowFormats={[drafts.variantLabel.row1, drafts.variantLabel.row2, drafts.variantLabel.row3]} />,
          title: 'Variant label test',
          pageCss: printPageCss('variant-label', drafts.variantLabel),
        });
      } else {
        await printDocument({
          node: <PriceTagSheetPages labels={priceTagLabels} settings={drafts.priceTag} />,
          title: 'Price tag test',
          pageCss: printPageCss('price-tag', drafts.priceTag),
        });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
    }
  };

  const thermalSize = thermalPageSize(drafts.thermalInvoice);
  const normalSize = normalPageSize(drafts.normalInvoice);
  const courierSize = courierPageSize(drafts.courierLabel);
  const priceSize = labelSheetPageSize(drafts.priceTag);
  const courierPageCount = courierPreparation.labels.reduce((total, label) => total + label.pages.length, 0);

  const preview = (() => {
    switch (document) {
      case 'thermal-invoice':
        return (
          <PreviewFrame widthMm={thermalSize.widthMm} caption={`${pageSizeCaption('thermal-invoice', drafts.thermalInvoice)} · continuous length`} testId="preview-thermal">
            <ThermalInvoiceDocument invoice={invoice} settings={drafts.thermalInvoice} />
          </PreviewFrame>
        );
      case 'normal-invoice':
        return (
          <PreviewFrame
            widthMm={normalSize.widthMm}
            heightMm={normalSize.heightMm}
            caption={`${drafts.normalInvoice.paperSize} · ${drafts.normalInvoice.orientation} · ${pageSizeCaption('normal-invoice', drafts.normalInvoice)}`}
            testId="preview-normal"
          >
            <NormalInvoiceDocument invoice={invoice} settings={drafts.normalInvoice} />
          </PreviewFrame>
        );
      case 'courier-label':
        return (
          <PreviewFrame
            widthMm={courierSize.widthMm}
            heightMm={courierSize.heightMm}
            caption={`${pageSizeCaption('courier-label', drafts.courierLabel)} · ${courierPreparation.labels.length} label(s) · ${courierPageCount} page(s)${courierPreparation.labels.length > 4 ? ' · first 4 shown' : ''}`}
            testId="preview-courier"
          >
            {courierPreparation.labels.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">Preparing labels…</p>
            ) : (
              <CourierLabelSheet
                labels={courierPreparation.labels.slice(0, 4)}
                settings={drafts.courierLabel}
                preview
              />
            )}
          </PreviewFrame>
        );
      case 'rack-label': {
        const size = labelSheetPageSize(drafts.rackLabel);
        return (
          <PreviewFrame
            widthMm={size.widthMm}
            heightMm={size.heightMm}
            caption={`${drafts.rackLabel.layoutMode} · ${drafts.rackLabel.pageOrientation} · ${pageSizeCaption('rack-label', drafts.rackLabel)} · ${rackLabelSamples.length} label(s)`}
            testId="preview-rack-label"
          >
            <TextRowSheetPages document="rack-label" labels={rackLabelSamples.slice(0, MAX_PREVIEW_LABELS)} settings={drafts.rackLabel} rowFormats={[drafts.rackLabel.row]} preview />
          </PreviewFrame>
        );
      }
      case 'variant-label': {
        const size = labelSheetPageSize(drafts.variantLabel);
        return (
          <PreviewFrame
            widthMm={size.widthMm}
            heightMm={size.heightMm}
            caption={`${drafts.variantLabel.layoutMode} · ${drafts.variantLabel.pageOrientation} · ${pageSizeCaption('variant-label', drafts.variantLabel)} · ${variantLabelSamples.length} label(s)`}
            testId="preview-variant-label"
          >
            <TextRowSheetPages
              document="variant-label"
              labels={variantLabelSamples.slice(0, MAX_PREVIEW_LABELS)}
              settings={drafts.variantLabel}
              rowFormats={[drafts.variantLabel.row1, drafts.variantLabel.row2, drafts.variantLabel.row3]}
              preview
            />
          </PreviewFrame>
        );
      }
      default:
        return (
          <PreviewFrame
            widthMm={priceSize.widthMm}
            heightMm={priceSize.heightMm}
            caption={`${drafts.priceTag.layoutMode} · ${drafts.priceTag.pageOrientation} · ${pageSizeCaption('price-tag', drafts.priceTag)} · ${priceTagLabels.length} label(s)`}
            testId="preview-price-tag"
          >
            <PriceTagSheetPages labels={priceTagLabels.slice(0, MAX_PREVIEW_LABELS)} settings={drafts.priceTag} preview />
          </PreviewFrame>
        );
    }
  })();

  const preparationIssues = document === 'courier-label'
    ? [...courierPreparation.errors, ...courierPreparation.warnings]
    : [];

  return (
    <div className="space-y-4" data-testid="printing-workspace" data-document={document}>
      <Tabs value={document} onValueChange={selectDocument}>
        <TabsList aria-label="Printable documents" className="flex w-full flex-wrap justify-start gap-1">
          {PRINT_DOCUMENTS.map((id) => (
            <TabsTrigger key={id} value={id} className="gap-2">
              {PRINT_DOCUMENT_LABELS[id]}
              {JSON.stringify(getPrintDocument(drafts, id)) !== JSON.stringify(getPrintDocument(saved, id)) ? <span className="size-1.5 rounded-full bg-primary" aria-label="unsaved changes" /> : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{PRINT_DOCUMENT_LABELS[document]} settings</p>
          <p className="text-xs text-muted-foreground">
            {dirty ? 'Unsaved changes — the preview already reflects them.' : 'All changes saved.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dirty ? <Badge variant="warning">Unsaved</Badge> : null}
          <Button type="button" size="sm" variant="outline" onClick={resetDocument} disabled={pending}>
            <RotateCcw className="size-4" /> Reset this document
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={revertDocument} disabled={pending || !dirty}>
            <Undo2 className="size-4" /> Discard changes
          </Button>
          <Button type="button" size="sm" loading={pending} onClick={save} disabled={pending || !dirty} data-testid="save-print-settings">
            <Save className="size-4" /> Save {PRINT_DOCUMENT_LABELS[document].toLowerCase()}
          </Button>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(380px,620px)]">
        <div className="min-w-0 space-y-3">
          {document === 'thermal-invoice' ? (
            <ThermalInvoicePanel settings={drafts.thermalInvoice} onChange={(value) => patch('thermal-invoice', value)} />
          ) : null}
          {document === 'normal-invoice' ? (
            <NormalInvoicePanel settings={drafts.normalInvoice} onChange={(value) => patch('normal-invoice', value)} />
          ) : null}
          {document === 'courier-label' ? (
            <CourierLabelPanel settings={drafts.courierLabel} onChange={(value) => patch('courier-label', value)} />
          ) : null}
          {document === 'price-tag' ? (
            <PriceTagPanel settings={drafts.priceTag} onChange={(value) => patch('price-tag', value)} />
          ) : null}
          {document === 'rack-label' ? (
            <RackLabelPanel settings={drafts.rackLabel} onChange={(value) => patch('rack-label', value)} />
          ) : null}
          {document === 'variant-label' ? (
            <VariantLabelPanel settings={drafts.variantLabel} onChange={(value) => patch('variant-label', value)} />
          ) : null}
        </div>

        <div className="space-y-4 self-start xl:sticky xl:top-20">
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
              <CardTitle className="text-base">Live preview</CardTitle>
              <Button type="button" size="sm" variant="outline" onClick={printTestPage} loading={printing} disabled={printing}>
                <Printer className="size-4" /> Print test page
              </Button>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Rendered by the same components the print route uses, at the real physical size and scaled only for the screen.
              </p>
              {preparationIssues.length > 0 ? (
                <ul className="space-y-1 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs" aria-live="polite">
                  {preparationIssues.slice(0, 4).map((issue) => (
                    <li key={issue} className="flex gap-1.5">
                      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                      <span>{issue}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {preview}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Test data</CardTitle>
            </CardHeader>
            <CardContent>
              {document === 'thermal-invoice' || document === 'normal-invoice' ? (
                <SampleInvoiceEditor
                  sample={invoiceSample}
                  onChange={setInvoiceSample}
                  onReset={() => setInvoiceSample(DEFAULT_INVOICE_SAMPLE)}
                  onLoadLong={() => setInvoiceSample(LONG_INVOICE_SAMPLE)}
                />
              ) : null}
              {document === 'courier-label' ? (
                <SampleCourierEditor
                  sample={courierSample}
                  onChange={setCourierSample}
                  onReset={() => setCourierSample(DEFAULT_COURIER_SAMPLE)}
                />
              ) : null}
              {document === 'price-tag' ? (
                <SamplePriceTagEditor
                  labels={priceTagSamples}
                  onChange={setPriceTagSamples}
                  onReset={() => setPriceTagSamples(defaultPriceTagSamples())}
                />
              ) : null}
              {document === 'rack-label' ? (
                <SampleTextRowEditor
                  samples={rackSamples}
                  rowsPerLabel={1}
                  onChange={setRackSamples}
                  onReset={() => setRackSamples(defaultTextRowSamples(1))}
                />
              ) : null}
              {document === 'variant-label' ? (
                <SampleTextRowEditor
                  samples={variantSamples}
                  rowsPerLabel={2}
                  onChange={setVariantSamples}
                  onReset={() => setVariantSamples(defaultTextRowSamples(2))}
                />
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
