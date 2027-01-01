'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Printer, RotateCcw, Save, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { savePrintSettingsAction } from '@/features/pos/server/actions';
import {
  defaultPrintDocumentSettings,
  formatPrintSettingsIssues,
  savePrintDocumentSettingsSchema,
  type PriceTagDocumentSettings,
} from '@/features/pos/schemas/printing-settings.schema';
import { labelSheetPageSize, pageSizeCaption, printPageCss } from '@/features/pos/domain/print-documents';
import { PriceTagSheetPages, expandPriceTagLabels } from '@/features/pos/ui/components/print-documents/price-tag-document';
import { printDocument } from './print-document';
import { PreviewFrame } from './preview-frame';
import { PriceTagPanel } from './price-tag-panel';
import { SamplePriceTagEditor } from './sample-price-tag-editor';
import { defaultPriceTagSamples, type PriceTagSample } from './sample-data';

const MAX_PREVIEW_LABELS = 24;

/**
 * Price-tag configuration only.
 *
 * The same `PriceTagPanel`, preview renderer, sample editor, validation schema
 * and save action as the unified printing workspace — nothing about price-tag
 * settings is configured twice or stored twice: this page edits the very same
 * `priceTag` document inside `pos.printing_settings`. Users without
 * `printing.settings.manage` see the configuration read-only and get no save
 * or reset controls; the server action enforces the same boundary.
 */
export function PriceTagSettingsWorkspace({
  initialSettings,
  canManage,
}: {
  initialSettings: PriceTagDocumentSettings;
  canManage: boolean;
}) {
  const router = useRouter();
  const [saved, setSaved] = React.useState<PriceTagDocumentSettings>(initialSettings);
  const [draft, setDraft] = React.useState<PriceTagDocumentSettings>(initialSettings);
  const [pending, setPending] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);
  const [samples, setSamples] = React.useState<PriceTagSample[]>(defaultPriceTagSamples);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const labels = React.useMemo(() => expandPriceTagLabels(samples), [samples]);

  const save = async () => {
    const parsed = savePrintDocumentSettingsSchema.safeParse({ document: 'price-tag', settings: draft });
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
    setSaved(draft);
    toast.success('Price tag settings saved.');
    router.refresh();
  };

  const resetDocument = () => {
    setDraft(defaultPrintDocumentSettings('price-tag'));
    toast.message('Price tag settings reset to defaults. Save to keep them.');
  };

  const printTestPage = async () => {
    setPrinting(true);
    try {
      await printDocument({
        node: <PriceTagSheetPages labels={labels} settings={draft} />,
        title: 'Price tag test',
        pageCss: printPageCss('price-tag', draft),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
    }
  };

  const size = labelSheetPageSize(draft);

  return (
    <div className="space-y-4" data-testid="price-tag-settings-workspace">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">Price tag settings</p>
          <p className="text-xs text-muted-foreground">
            {canManage
              ? dirty
                ? 'Unsaved changes — the preview already reflects them.'
                : 'All changes saved.'
              : 'You can view this configuration. Saving requires the printing settings permission.'}
          </p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            {dirty ? <Badge variant="warning">Unsaved</Badge> : null}
            <Button type="button" size="sm" variant="outline" onClick={resetDocument} disabled={pending}>
              <RotateCcw className="size-4" /> Reset to defaults
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setDraft(saved)} disabled={pending || !dirty}>
              <Undo2 className="size-4" /> Discard changes
            </Button>
            <Button type="button" size="sm" loading={pending} onClick={save} disabled={pending || !dirty} data-testid="save-price-tag-settings">
              <Save className="size-4" /> Save price tag settings
            </Button>
          </div>
        ) : null}
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(380px,620px)]">
        <div className="min-w-0 space-y-3">
          {canManage ? (
            <PriceTagPanel settings={draft} onChange={(value) => setDraft((current) => ({ ...current, ...value }))} />
          ) : (
            <fieldset disabled aria-label="Price tag configuration (read-only)" className="min-w-0">
              <PriceTagPanel settings={draft} onChange={() => {}} />
            </fieldset>
          )}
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
              <PreviewFrame
                widthMm={size.widthMm}
                heightMm={size.heightMm}
                caption={`${draft.layoutMode} · ${draft.pageOrientation} · ${pageSizeCaption('price-tag', draft)} · ${labels.length} label(s)`}
                testId="preview-price-tag"
              >
                <PriceTagSheetPages labels={labels.slice(0, MAX_PREVIEW_LABELS)} settings={draft} preview />
              </PreviewFrame>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Test data</CardTitle>
            </CardHeader>
            <CardContent>
              <SamplePriceTagEditor labels={samples} onChange={setSamples} onReset={() => setSamples(defaultPriceTagSamples())} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
