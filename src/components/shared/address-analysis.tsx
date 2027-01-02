'use client';

import * as React from 'react';
import { MapPin, ScanSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { CONFIRM_CONFIDENCE, matchBangladeshAddress, type AddressMatchResult } from '@/lib/geo/bd-address-matcher';
import { cn } from '@/lib/utils';

/**
 * Bangladesh address analysis UI — the only place `matchBangladeshAddress`
 * meets a form. The ENGINE is a pure function in `src/lib/geo`; this component
 * adds the product rules around it:
 *
 *  - Analysis runs on demand only: when the address field loses focus after a
 *    change (`analyzeOnBlur`) or when staff press the "Check address" button
 *    (`analyzeNow`). Never per keystroke, and blur never re-opens for an
 *    address that was already analyzed unchanged.
 *  - EVERY genuine analysis opens this dialogue — match, district-only,
 *    ambiguous or no-match — on desktop (centred window) and mobile
 *    (full-screen) alike, so a silent no-op analysis can never be missed.
 *  - Values change ONLY via "Accept suggestions": confident results are
 *    applied as one (district, area) pair; a district-only result applies the
 *    district (and clears the area when the district changes, mirroring the
 *    forms' existing district-change rule); an area is NEVER applied without
 *    its district. "Keep current values" and closing (X / overlay) change
 *    nothing. The address text itself is never modified here.
 *  - Ambiguous results list every complete (district, area) candidate pair —
 *    never an isolated area — and offer no accept action to guess with.
 */

/** A patch the dialogue proposes. `area: undefined` = leave the area alone. */
export type AddressAnalysisAccept = { district: string; area?: string; clearArea?: boolean };

export function useAddressAnalysis() {
  const [open, setOpen] = React.useState(false);
  const lastAnalyzed = React.useRef<string | null>(null);
  const focusedValue = React.useRef<string | null>(null);

  /** Focus handler: remember what the field held when focus started. */
  const noteFocus = React.useCallback((address: string) => {
    focusedValue.current = (address ?? '').trim();
  }, []);

  /**
   * Blur handler: analyze only when the text CHANGED while the field was
   * focused (blur-after-change), and never re-analyze text that was already
   * analyzed unchanged. A field left untouched — including a prefilled one —
   * never opens the dialogue on blur.
   */
  const analyzeOnBlur = React.useCallback((address: string) => {
    const text = (address ?? '').trim();
    const valueAtFocus = focusedValue.current;
    focusedValue.current = null;
    if (!text) return;
    if (text === lastAnalyzed.current) return;
    // The field held this exact value when focus started: nothing changed
    // while the user was in it, so this blur is not a genuine analysis.
    if (valueAtFocus !== null && text === valueAtFocus) return;
    lastAnalyzed.current = text;
    setOpen(true);
  }, []);

  /** Manual trigger: an explicit request always analyzes. */
  const analyzeNow = React.useCallback((address: string) => {
    const text = (address ?? '').trim();
    if (!text) return;
    lastAnalyzed.current = text;
    setOpen(true);
  }, []);

  return { open, setOpen, noteFocus, analyzeOnBlur, analyzeNow };
}

function Confidence({ value }: { value: number }) {
  const percent = Math.round(value * 100);
  const strong = value >= CONFIRM_CONFIDENCE;
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1.5 py-0.5 text-xs font-medium tabular-nums',
        strong ? 'bg-success/15 text-success-foreground' : 'bg-warning/15 text-warning-foreground',
      )}
    >
      {strong ? '' : 'low '}
      {percent}%
    </span>
  );
}

function ValueRow({ label, value, bn, chip }: { label: string; value: string | null; bn?: string; chip?: string }) {
  return (
    <div className="flex items-center gap-2 py-1.5">
      <span className="w-24 shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      {value ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
          <MapPin className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 break-words">{value}</span>
          {bn ? <span className="min-w-0 break-words text-xs font-normal text-muted-foreground">{bn}</span> : null}
          {chip ? <span className="shrink-0 rounded bg-muted px-1 text-xs font-normal text-muted-foreground">{chip}</span> : null}
        </span>
      ) : (
        <span className="flex-1 text-sm text-muted-foreground">—</span>
      )}
    </div>
  );
}

export function AddressAnalysisDialog({
  open,
  onOpenChange,
  address,
  currentDistrict,
  currentArea,
  onAccept,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The address exactly as typed — analyzed, never modified. */
  address: string;
  currentDistrict: string;
  currentArea: string;
  /** Called once per accepted suggestion, before the dialogue closes. */
  onAccept: (patch: AddressAnalysisAccept) => void;
}) {
  const result: AddressMatchResult | null = React.useMemo(
    () => (open && (address ?? '').trim() ? matchBangladeshAddress(address) : null),
    [open, address],
  );

  const confident =
    Boolean(result?.district) &&
    (result?.status === 'matched' || result?.status === 'district_only') &&
    (result?.confidence ?? 0) >= CONFIRM_CONFIDENCE;

  const accept = () => {
    if (!result?.district || !confident) return;
    const districtChanged = result.district.en !== (currentDistrict ?? '').trim();
    onAccept({
      district: result.district.en,
      // A changed district invalidates the previously held area (the forms'
      // own district-change rule clears it), so say so explicitly.
      ...(result.area
        ? { area: result.area.en }
        : districtChanged
          ? { clearArea: true }
          : {}),
    });
    onOpenChange(false);
  };

  const title = 'Analyze address';
  const heading = (() => {
    switch (result?.status) {
      case 'matched':
        return 'Location detected';
      case 'district_only':
        return 'District detected';
      case 'ambiguous':
        return 'Several districts match';
      case 'no_match':
        return 'No location found';
      default:
        return '';
    }
  })();

  const description = (() => {
    switch (result?.status) {
      case 'matched':
        return 'Check the detected district and area below, then accept them or keep what you picked.';
      case 'district_only':
        return 'The address names a district but no recognizable area. Accept the district, or keep your values.';
      case 'ambiguous':
        return 'The address matches an area name that exists in more than one district. Pick the pair yourself below — nothing is changed automatically.';
      case 'no_match':
        return 'No district or area in this address could be matched. Your selected values are kept.';
      default:
        return '';
    }
  })();

  return (
    <FullScreenDialog open={open} onOpenChange={onOpenChange} title={title} description={description}>
      <div className="flex flex-col gap-4 p-4">
        <section aria-label="Analysis result" className="rounded-lg border p-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{heading}</h3>
            {result && (result.status === 'matched' || result.status === 'district_only') ? (
              <Confidence value={result.confidence} />
            ) : null}
          </div>
          {result ? (
            <div>
              <ValueRow label="District" value={result.district?.en ?? null} bn={result.district?.bn} />
              <ValueRow label="Area/Thana" value={result.area?.en ?? null} bn={result.area?.bn} />
              {result.status === 'ambiguous' ? (
                <ul className="mt-2 divide-y rounded-md border" data-testid="analysis-candidates">
                  {result.candidates.map((pair) => (
                    <li key={`${pair.district.en}/${pair.area?.en}`} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                      <span className="min-w-0 break-words font-medium">{pair.area?.en}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">in</span>
                      <span className="min-w-0 break-words">{pair.district.en}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {result.status === 'matched' && result.area ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {result.area.en} is in {result.district?.en} — accepting applies both together.
                </p>
              ) : null}
              {result.status === 'matched' && !confident ? (
                <p className="mt-1 text-xs text-warning-foreground">
                  The match confidence is too low to apply automatically. Verify the spelling or pick the area yourself.
                </p>
              ) : null}
            </div>
          ) : null}
        </section>

        <section aria-label="Currently selected values" className="rounded-lg border p-3">
          <h3 className="mb-1 text-sm font-semibold">Your current selection</h3>
          <div>
            <ValueRow label="District" value={(currentDistrict ?? '').trim() || null} />
            <ValueRow label="Area/Thana" value={(currentArea ?? '').trim() || null} />
          </div>
        </section>

        <div className="flex flex-col gap-2">
          <Button type="button" onClick={accept} disabled={!confident} data-testid="analysis-accept">
            Accept suggestions
          </Button>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="analysis-keep">
            Keep current values
          </Button>
        </div>
      </div>
    </FullScreenDialog>
  );
}

/** Small manual trigger rendered beside an address field. */
export function CheckAddressButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onClick} disabled={disabled} className="gap-1.5" data-testid="check-address">
      <ScanSearch className="size-3.5" aria-hidden />
      Check address
    </Button>
  );
}
