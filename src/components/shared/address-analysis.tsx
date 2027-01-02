'use client';

import * as React from 'react';
import { MapPin, ScanSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { CONFIRM_CONFIDENCE, matchBangladeshAddress, normalizeAddressText, type AddressMatchResult } from '@/lib/geo/bd-address-matcher';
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
 *
 * LIVE MATCHING (only when the hook receives `{ address, district, area }`):
 * while the user types or pastes, once the normalized address reaches 6+
 * characters, `matchBangladeshAddress` runs on a short debounce. Only a
 * confident, complete District → Area/Thana pair becomes an automatic
 * `AddressSuggestionDialog` (never district-only, ambiguous, no-match or
 * low-confidence results — those stay in the manual dialogue). A dismissed
 * pair is not re-proposed for the same typing session; a materially different
 * pair is; clearing the address resets the suppression. Every suggestion
 * carries the exact address it was computed from and is discarded as stale if
 * the address changed before acceptance. The manual Check address button is
 * unaffected by any of this and always analyzes.
 */

/** Live matching trigger: minimum normalized address length. */
export const LIVE_MIN_LENGTH = 6;
/** Live matching debounce, so rapid typing does not re-run the matcher. */
export const LIVE_DEBOUNCE_MS = 250;

/** A confident live suggestion, bound to the exact address it was computed from. */
export type LiveAddressSuggestion = {
  /** Trimmed address snapshot the result was computed from (staleness guard). */
  address: string;
  district: string;
  districtBn?: string;
  area: string;
  areaBn?: string;
  /** `${district}/${area}` — the deduplication key. */
  key: string;
};

/** A patch the dialogue proposes. `area: undefined` = leave the area alone. */
export type AddressAnalysisAccept = { district: string; area?: string; clearArea?: boolean };

export function useAddressAnalysis(options?: { address?: string; district?: string; area?: string }) {
  const [open, setOpen] = React.useState(false);
  const [suggestion, setSuggestion] = React.useState<LiveAddressSuggestion | null>(null);
  const lastAnalyzed = React.useRef<string | null>(null);
  const focusedValue = React.useRef<string | null>(null);
  // Pair keys the user dismissed (or accepted) during this typing session —
  // the same District → Area/Thana suggestion never reopens until the address
  // is cleared (which resets the set) or a materially different pair appears.
  const dismissedKeys = React.useRef<Set<string>>(new Set());
  // Address → result identity already presented live. Blur-after-change uses
  // this to avoid reopening the manual dialogue for an identical result the
  // live matcher already showed for the same address.
  const presentedLive = React.useRef<Map<string, string>>(new Map());
  const debounceRef = React.useRef<number | null>(null);
  const openRef = React.useRef(open);
  openRef.current = open;

  /** Focus handler: remember what the field held when focus started. */
  const noteFocus = React.useCallback((address: string) => {
    focusedValue.current = (address ?? '').trim();
  }, []);

  /**
   * Blur handler: analyze only when the text CHANGED while the field was
   * focused (blur-after-change), never re-analyze text that was already
   * analyzed, and skip when the live matcher already presented the identical
   * result for this exact address. A field left untouched — including a
   * prefilled one — never opens the dialogue on blur.
   */
  const analyzeOnBlur = React.useCallback(
    (address: string) => {
      const text = (address ?? '').trim();
      const valueAtFocus = focusedValue.current;
      focusedValue.current = null;
      if (!text) return;
      if (text === lastAnalyzed.current) return;
      // The field held this exact value when focus started: nothing changed
      // while the user was in it, so this blur is not a genuine analysis.
      if (valueAtFocus !== null && text === valueAtFocus) return;
      if (presentedLive.current.has(text)) {
        // The live matcher already showed a suggestion for this exact text;
        // reopening the manual dialogue for the same result would be noise.
        lastAnalyzed.current = text;
        return;
      }
      lastAnalyzed.current = text;
      setOpen(true);
    },
    [],
  );

  /** Manual trigger: an explicit request always analyzes, even if the same
   * live suggestion was shown and dismissed before. */
  const analyzeNow = React.useCallback((address: string) => {
    const text = (address ?? '').trim();
    if (!text) return;
    lastAnalyzed.current = text;
    setOpen(true);
  }, []);

  // Latest committed suggestion, readable inside stable callbacks.
  const suggestionRef = React.useRef<LiveAddressSuggestion | null>(null);
  suggestionRef.current = suggestion;

  const dismissSuggestion = React.useCallback(() => {
    const current = suggestionRef.current;
    if (current) dismissedKeys.current.add(current.key);
    setSuggestion(null);
  }, []);

  /**
   * Accept the current suggestion through the form's own onChange contract.
   * A suggestion computed for an older address is stale and is discarded
   * without touching the form. Acceptance never modifies the address text.
   */
  const acceptSuggestion = React.useCallback(
    (address: string, onApply: (patch: { district: string; area: string }) => void) => {
      const current = suggestionRef.current;
      if (!current) return;
      if ((address ?? '').trim() !== current.address) {
        setSuggestion(null); // stale — discard silently, change nothing
        return;
      }
      dismissedKeys.current.add(current.key);
      onApply({ district: current.district, area: current.area });
      setSuggestion(null);
    },
    [],
  );

  const address = options?.address ?? '';
  const district = options?.district ?? '';
  const area = options?.area ?? '';

  // ---- Live matching: watch the address, debounce, propose confident pairs.
  React.useEffect(() => {
    const normalized = normalizeAddressText(address);
    if (!normalized || normalized.length < LIVE_MIN_LENGTH) {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      // A cleared address starts a genuinely new entry: reset both suppression
      // layers (dismissed pairs AND what was already presented live).
      if (!normalized) {
        dismissedKeys.current.clear();
        presentedLive.current.clear();
      }
      return;
    }
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      const text = (address ?? '').trim();
      const result = matchBangladeshAddress(address);
      // Only a confident, complete District → Area/Thana pair is actionable.
      if (result.status !== 'matched' || !result.district || !result.area) return;
      if (result.confidence < CONFIRM_CONFIDENCE) return;
      if (result.area.source === 'spelling_variant') return;
      const key = `${result.district.en}/${result.area.en}`;
      const summary = `matched:${key}`;
      // Already presented live for this exact text → never reopen.
      if (presentedLive.current.get(text) === summary) return;
      // Dismissed (or accepted) during this session → do not reopen; a
      // materially different pair gets a fresh key and remains eligible.
      if (dismissedKeys.current.has(key)) return;
      // Already the selected values → nothing to change.
      if (result.district.en === district.trim() && result.area.en === area.trim()) return;
      // The manual dialogue is open → do not stack a second dialog.
      if (openRef.current) return;
      presentedLive.current.set(text, summary);
      setSuggestion({
        address: text,
        district: result.district.en,
        districtBn: result.district.bn,
        area: result.area.en,
        areaBn: result.area.bn,
        key,
      });
    }, LIVE_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [address, district, area]);

  return {
    open,
    setOpen,
    noteFocus,
    analyzeOnBlur,
    analyzeNow,
    suggestion,
    /** Render the live suggestion only when the manual dialogue is NOT open. */
    suggestionOpen: suggestion !== null && !open,
    acceptSuggestion,
    dismissSuggestion,
  };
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

/**
 * The live-matching suggestion popup: appears automatically when the debounced
 * matcher produces a confident District → Area/Thana pair while the user types
 * or pastes. Shares `FullScreenDialog` with the manual dialogue, but shows only
 * the proposed pair plus the current selection, with two actions —
 * "Accept suggestion" (applies both values through the form's own onChange
 * contract) and "Dismiss" (changes nothing). Never rendered at the same time
 * as the manual dialogue.
 */
export function AddressSuggestionDialog({
  open,
  suggestion,
  currentDistrict,
  currentArea,
  onAccept,
  onDismiss,
}: {
  open: boolean;
  suggestion: LiveAddressSuggestion | null;
  currentDistrict: string;
  currentArea: string;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  const title = 'Suggested location';
  const description = 'Detected while you typed. Accept to fill the District and Area/Thana, or dismiss to keep your values.';

  return (
    <FullScreenDialog open={open} onOpenChange={(next) => { if (!next) onDismiss(); }} title={title} description={description}>
      <div className="flex flex-col gap-4 p-4">
        <section aria-label="Suggested location" className="rounded-lg border p-3" data-testid="suggestion-values">
          <div>
            <ValueRow label="District" value={suggestion?.district ?? null} bn={suggestion?.districtBn} />
            <ValueRow label="Area/Thana" value={suggestion?.area ?? null} bn={suggestion?.areaBn} />
          </div>
        </section>

        <section aria-label="Currently selected values" className="rounded-lg border p-3">
          <h3 className="mb-1 text-sm font-semibold">Your current selection</h3>
          <div>
            <ValueRow label="District" value={(currentDistrict ?? '').trim() || null} />
            <ValueRow label="Area/Thana" value={(currentArea ?? '').trim() || null} />
          </div>
        </section>

        <div className="flex flex-col gap-2">
          <Button type="button" onClick={onAccept} disabled={!suggestion} data-testid="suggestion-accept">
            Accept suggestion
          </Button>
          <Button type="button" variant="outline" onClick={onDismiss} data-testid="suggestion-dismiss">
            Dismiss
          </Button>
        </div>
      </div>
    </FullScreenDialog>
  );
}
