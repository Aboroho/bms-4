'use client';

import * as React from 'react';
import { BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import {
  ORDER_SPREADSHEET_FIELDS,
  SPREADSHEET_FUNCTIONS,
} from '../../shared';

/**
 * The user manual (§10), mandatory companion to the sync manager. Reference
 * tables are GENERATED from the engine's registries (field library, per-item
 * fields, function catalogue) so they can never drift from what the engine
 * actually accepts; the walkthrough sections carry the worked examples.
 * Responsive and keyboard-accessible; closing never touches the editor's
 * draft state.
 */

function Section(props: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2" aria-labelledby={`manual-${props.id}`}>
      <h3 id={`manual-${props.id}`} className="scroll-mt-4 text-sm font-semibold">
        {props.title}
      </h3>
      {props.children}
    </section>
  );
}

function Table(props: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b bg-muted/50 text-muted-foreground">
            {props.head.map((cell) => (
              <th key={cell} className="px-2.5 py-1.5 font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row, index) => (
            <tr key={index} className="border-b last:border-0">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-2.5 py-1.5 align-top">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">{children}</code>;
}

const TS02_EXAMPLE = Table({
  head: ['Cell mapping', 'Result'],
  rows: [
    [<Code key="t">{'{{#repeat item.quantity as unit separator=" "}}[{{item.sku}}]{{/repeat}}'}</Code>,
      <span key="r" className="font-mono text-[11px]">[TS-02] [TS-02] [TS-02]</span>,
    ],
  ],
});

export function SpreadsheetManualDialog(props: { storeName?: string }) {
  const [open, setOpen] = React.useState(false);
  const { storeName } = props;
  const scrollRef = React.useRef<HTMLDivElement | null>(null);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="spreadsheet-manual-open"
      >
        <BookOpen className="size-4" aria-hidden />
        Guide
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Spreadsheet sync guide"
        description="How order syncing works, what each setting does, and what BMS never touches."
        desktopClassName="h-[92dvh] max-h-[92dvh] w-[92vw] max-w-[92vw] sm:max-w-3xl"
        mobileDefaultHeight={0.94}
      >
        <div ref={scrollRef} className="space-y-6 text-sm" data-testid="spreadsheet-manual">
          <Section id="getting-started" title="Getting started">
            <ol className="list-decimal space-y-1 pl-5">
              <li>Connect Google Sheets under Integrations (one time).</li>
              <li>Open <strong>Spreadsheet sync</strong> here on the Orders page and choose a workbook from your own Google account — BMS lists names only and never opens your files beyond the worksheets you configure.</li>
              <li>Pick one or more worksheets (tabs). Each tab gets its own mapping, its own row layout, and its own sync state.</li>
              <li>Map the columns, check the preview, then <strong>Save</strong> and run the read-only <strong>Test</strong>.</li>
              <li>Every order change after that syncs automatically; you can also queue a manual run.</li>
            </ol>
          </Section>

          <Section id="mapping" title="Mapping columns">
            <p>
              Every column you map gets a template — plain text mixed with fields like <Code>{'{customer.name}'}</Code>. Tap a
              field chip, then tap a column to insert it (or drag on desktop). Unmapped columns are never written, so your own
              notes and formulas stay untouched.
            </p>
            <Table
              head={['Field', 'Type', 'Description']}
              rows={ORDER_SPREADSHEET_FIELDS.map((field) => [
                <Code key={field.path}>{`{{${field.path}}}`}</Code>,
                <span key={`${field.path}-t`} className="text-muted-foreground">{field.valueType}</span>,
                field.description,
              ])}
            />
          </Section>

          <Section id="items" title="Order items: one cell, one row per item, or one row per unit">
            <p>Three ways to put line items on a sheet, chosen per worksheet under <strong>Rows per order</strong>:</p>
            <Table
              head={['Mode', 'What a 2-item order produces', 'Best for']}
              rows={[
                [
                  <span key="a" className="font-medium">One row per order</span>,
                  'One row; item names, SKUs, quantities collapse into one cell each — one line per item, always line-aligned.',
                  'Compact order logs and pivot-friendly sheets',
                ],
                [
                  <span key="b" className="font-medium">One row per item</span>,
                  'Two rows sharing the order code; order fields repeat on every row.',
                  'Dispatch picking lists, item-level tracking',
                ],
                [
                  <span key="c" className="font-medium">One row per unit</span>,
                  'A row per UNIT: an item with quantity 3 becomes 3 rows.',
                  'Barcode scans and per-unit packing',
                ],
              ]}
            />
            <p className="mt-2">
              Per-item fields — <Code>{'{item.name}'}</Code>, <Code>{'{item.sku}'}</Code>, <Code>{'{item.quantity}'}</Code>,{' '}
              <Code>{'{item.unitPrice}'}</Code>, <Code>{'{item.lineTotal}'}</Code>, <Code>{'{item.variant}'}</Code>,{' '}
              <Code>{'{item.status}'}</Code> — appear in the field library once a row group uses <em>Order items</em>. They only
              work inside that row group (or an <Code>{'{#each order.items as item}'}</Code> loop).
            </p>
            <p className="mt-2 font-medium">Before and after (one row per item):</p>
            <Table
              head={['Before (one row per order)', 'After (one row per item)']}
              rows={[
                [
                  <span key="1" className="whitespace-pre-line font-mono text-[11px]">{'ORD-50 | Leather Bag\nCanvas Tote | 2\n1'}</span>,
                  <span key="2" className="whitespace-pre-line font-mono text-[11px]">{'ORD-50 | Leather Bag | 2\nORD-50 | Canvas Tote | 1'}</span>,
                ],
              ]}
            />
          </Section>

          <Section id="repeat-text" title="Repeating text inside ONE cell">
            <p>
              Sometimes the cell itself must repeat a fragment per unit — e.g. three scans of the same SKU in one cell. Use{' '}
              <Code>{'{#repeat item.quantity as unit separator=" "}}…{/repeat}'}</Code> inside an item row group:
            </p>
            {TS02_EXAMPLE}
            <p className="mt-2">
              Inside the loop, <Code>{'{unit.index}'}</Code> counts units (1, 2, 3…), and <Code>{'{unit.first}'}</Code> /{' '}
              <Code>{'{unit.last}'}</Code> mark the first and last repetition. This is different from row-per-unit mode: the
              cell stays one cell, the row stays one row.
            </p>
          </Section>

          <Section id="modes" title="Row groups (custom layouts)">
            <p>
              <strong>Custom row groups</strong> combines templates: for example a summary row (order totals) followed by one
              row per item. Templates run top to bottom, and you can reorder them. Several groups may all use Order items.
            </p>
          </Section>

          <Section id="conditions" title="Conditions and functions">
            <p>
              <Code>{'{#if}'}{' … '}{'{{else}}'}{' … '}{'{/if}'}</Code> renders different text per row — inside an item group you
              can test item fields, e.g. <Code>{'{#if item.quantity > 1}'}{'Bulk'}{'{/if}'}</Code>. Comparisons need numbers on
              both sides; an empty value is never equal to a number.
            </p>
            <Table
              head={['Function', 'What it does', 'Example → result']}
              rows={SPREADSHEET_FUNCTIONS.map((fn) => [
                <Code key={fn.name}>{fn.signature}</Code>,
                fn.description,
                <span key={`${fn.name}-e`} className="font-mono text-[11px]">
                  {`{{${fn.example}}}`} → {fn.exampleResult}
                </span>,
              ])}
            />
            <p className="mt-2">
              Safety rules: values are written literally (a cell starting with <Code>=</Code> can never become a formula),
              unknown fields or functions fail validation before saving, and there is no way to run arbitrary code.
            </p>
          </Section>

          <Section id="inserting" title="How inserting rows works">
            <p>
              When a new order (or a new item on an existing order) arrives, BMS inserts empty rows at the right position —{' '}
              <strong>between the previous order block and the next one</strong> — and rows below shift down automatically.
              Existing rows keep their formatting. Example:
            </p>
            <Table
              head={['Before', 'After ORD-50 grows a third item']}
              rows={[
                [
                  <span key="1" className="whitespace-pre-line font-mono text-[11px]">{'10 | ORD-49 …\n11 | ORD-50 item A\n12 | ORD-50 item B\n13 | ORD-51 …'}</span>,
                  <span key="2" className="whitespace-pre-line font-mono text-[11px]">{'10 | ORD-49 …\n11 | ORD-50 item A\n12 | ORD-50 item B\n13 | ORD-50 item C  ← inserted\n14 | ORD-51 …  (shifted down)'}</span>,
                ],
              ]}
            />
            <p className="mt-2">
              Every row BMS writes carries an invisible identity in the key column (shown faintly in the preview). Rows with
              that identity are updated, moved, or removed by BMS; rows <em>without</em> it — yours, or another tool&apos;s — are
              never modified. Removing the order or the destination from BMS never deletes spreadsheet rows.
            </p>
          </Section>

          <Section id="preview" title="Preview and troubleshooting">
            <p>
              The preview runs the exact same engine the background sync uses, read-only, against your live sheet and a
              sample order — switch orders to compare. Badges tell you what a sync would change: <span className="rounded bg-primary/10 px-1 font-medium text-primary">New row</span>,{' '}
              <span className="rounded bg-amber-500/15 px-1 font-medium">Will update</span>,{' '}
              <span className="rounded bg-destructive/10 px-1 font-medium text-destructive">Remove</span>, and already-synced.
            </p>
            <Table
              head={['Symptom', 'Meaning']}
              rows={[
                ['“…is not a field this module offers”', 'The template uses a field that does not exist — pick from the field library.'],
                ['“addresses one list entry — wrap it in…”', 'An item field was used outside an item row group or loop.'],
                ['“already contains ORD-… but is not managed”', 'A manual row shows an order code where BMS would write one — move or remove it, then retry.'],
                ['“repeats the identity of another row”', 'Two rows share the same automation identity — delete one of the duplicates.'],
                ['Preview shows more rows than expected', 'Quantities drive unit rows; check the “One row per unit” setting.'],
              ]}
            />
            <p className="mt-2">
              {storeName ? <>Workbook access problems: check that <strong>{storeName}</strong>&apos;s Google account can open the file, then run the read-only Test again.</> : null}
            </p>
          </Section>
        </div>
      </ResponsiveDialog>
    </>
  );
}