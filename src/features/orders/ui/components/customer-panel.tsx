'use client';

import * as React from 'react';
import { CheckCircle2, Loader2, MapPin, Plus, UserPlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { FieldRow, FormField } from '@/components/shared/form-field';
import { DistrictSelect, UpazilaSelect } from '@/components/shared/location-selects';
import { AddressAnalysisDialog, AddressSuggestionDialog, CheckAddressButton, useAddressAnalysis } from '@/components/shared/address-analysis';
import { lookupCustomersAction } from '@/features/customers/server/actions';
import type { CustomerMatch } from '@/features/customers/server';
import { checkOrderPhoneDeliveryHistoryAction } from '@/features/orders/server/actions';
import { DeliveryHistory, type DeliveryHistoryView } from '@/features/orders/ui/components/delivery-history';
import { bengaliToEnglishDigits, formatPhone, isValidPhone, normalizePhone, toBengaliDigits } from '@/lib/validation/phone';
import { formatRelative } from '@/lib/dates';
import { findDistrict } from '@/lib/geo/bd-locations';
import { cn } from '@/lib/utils';

type CustomerErrors = {
  customerName?: string;
  customerPhone?: string;
  customerAltPhone?: string;
  deliveryAddress?: string;
  deliveryDistrict?: string;
  deliveryUpazila?: string;
};

export type AddressChoice = { addressLine: string; district: string; upazila: string | null; label: string | null };

/**
 * Customer resolution during order entry.
 *
 * There is no separate "existing customer" search any more. Staff type the
 * phone number they were given, exactly as they would on paper; once it is a
 * valid mobile number the panel looks it up on its own and, when it finds the
 * person, shows who they are and every address saved against that number. One
 * of those addresses can be picked (which fills line, district and upazila), or
 * staff ignore them and type a new one — the order always keeps its own copy.
 *
 * There is deliberately NO name search here: a customer is identified by the
 * phone number they gave, and the panel never offers another way to pull a
 * saved profile into an order (the customers workspace still has its own
 * search for profile management). Picking never merges profiles: two people
 * on one number stay two people (spec 6.2).
 */
/**
 * One phone-number text input with Bengali-numeral support.
 *
 * Bengali digits (০-৯) typed or pasted anywhere in the number are converted
 * to English digits IMMEDIATELY, in place: spaces, hyphens, parentheses and
 * the `+` prefix pass through untouched, and the conversion is one code
 * point per digit, so the caret can simply be re-set to the same indices —
 * it never jumps to the beginning or end while editing the middle of a
 * number. The controlled value the form keeps is always English digits.
 *
 * When Bengali numerals were actually entered, a small UI-only reference
 * above the input shows the CURRENT value rendered in Bengali digits, so
 * staff can read back what they typed. It is per-input display state only —
 * it is never part of the order or customer payload — and removing it only
 * hides the reference; the phone value itself is untouched. English-only
 * entry never shows a reference.
 */
function PhoneTextInput({
  id,
  value,
  onChange,
  onBlur,
  autoComplete,
  ariaDescribedBy,
  className,
  trailing = null,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: (value: string) => void;
  autoComplete?: string;
  ariaDescribedBy?: string;
  className?: string;
  /** Status icon overlay (spinner / matched check), centered on the input. */
  trailing?: React.ReactNode;
}) {
  const [bengaliReference, setBengaliReference] = React.useState(false);

  // The reference mirrors the current value; once the field is emptied it
  // resets, so later English-only entry never shows a stale (or any) reference.
  React.useEffect(() => {
    if (!value) setBengaliReference(false);
  }, [value]);

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const raw = input.value;
    const converted = bengaliToEnglishDigits(raw);
    if (converted !== raw) {
      // Bengali numerals were present. Record the selection, write the
      // converted value back to the DOM, and restore the caret — the indices
      // are unchanged because the conversion preserves the string length.
      const start = input.selectionStart;
      const end = input.selectionEnd;
      setBengaliReference(true);
      input.value = converted;
      if (start !== null && end !== null) input.setSelectionRange(start, end);
      onChange(converted);
      return;
    }
    onChange(raw);
  };

  const referenceVisible = bengaliReference && value.length > 0;

  return (
    <div className="min-w-0">
      {referenceVisible ? (
        <p
          data-bengali-reference
          className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span lang="bn" className="break-all font-mono">
            {toBengaliDigits(value)}
          </span>
          <button
            type="button"
            aria-label="Hide Bengali number reference"
            title="Hide the Bengali numeral"
            className="shrink-0 rounded p-0.5 hover:bg-muted"
            onClick={() => setBengaliReference(false)}
          >
            <X className="size-3" aria-hidden />
          </button>
        </p>
      ) : null}
      <div className="relative">
        <Input
          id={id}
          inputMode="tel"
          autoComplete={autoComplete}
          value={value}
          onChange={handleChange}
          onBlur={onBlur ? (event) => onBlur(bengaliToEnglishDigits(event.currentTarget.value)) : undefined}
          aria-describedby={ariaDescribedBy}
          className={className}
        />
        {trailing}
      </div>
    </div>
  );
}

export function CustomerPanel({
  name,
  phone,
  altPhone,
  address,
  district,
  upazila,
  note,
  errors,
  onChange,
  onPick,
  customerId,
  selectedCustomer,
  onClearCustomer,
  saveCustomer,
  onSaveCustomerChange,
  canSearch = true,
  detailsOptional = false,
  storeId = null,
  checkDeliveryHistory = false,
}: {
  name: string;
  phone: string;
  altPhone: string;
  address: string;
  district: string;
  upazila: string;
  /**
   * The order's delivery note. Still part of this panel's contract — the field
   * is hidden in the UI, never removed from the order model, its server mapping
   * or the API — so it is accepted and carried, just no longer typed into here.
   */
  note: string;
  errors: CustomerErrors;
  onChange: (
    field: 'customerName' | 'customerPhone' | 'customerAltPhone' | 'deliveryAddress' | 'deliveryDistrict' | 'deliveryUpazila' | 'deliveryNote',
    value: string,
  ) => void;
  onPick: (customer: CustomerMatch) => void;
  customerId: string | null;
  selectedCustomer: CustomerMatch | null;
  onClearCustomer: () => void;
  saveCustomer: boolean;
  onSaveCustomerChange: (value: boolean) => void;
  canSearch?: boolean;
  /**
   * True for an in-store sale: the customer is standing at the counter, so name,
   * phone and address are conveniences rather than requirements.
   */
  detailsOptional?: boolean;
  /** The order's selected store. Delivery-history checks use THIS store's Steadfast account. */
  storeId?: string | null;
  /**
   * Run the automatic Steadfast/BMS delivery-history check for entered phone
   * numbers. Only new orders enable this; editing an existing order must not
   * call the fraud API merely because an old number is displayed. Even when
   * enabled, a check fires only after the user types (or picks) a number.
   */
  checkDeliveryHistory?: boolean;
}) {
  // The delivery note is accepted but never rendered as an input; the value is
  // carried straight back out to the order, so it stays untouched.
  void note;
  const [matches, setMatches] = React.useState<CustomerMatch[] | null>(null);
  const [looking, setLooking] = React.useState(false);
  const [lookedUpPhone, setLookedUpPhone] = React.useState<string | null>(null);

  const lookupPhone = React.useCallback(
    async (value: string) => {
      if (!canSearch || !isValidPhone(value)) return;
      setLooking(true);
      try {
        const result = await lookupCustomersAction({ phone: value });
        setLookedUpPhone(value);
        if (result.ok) setMatches(result.data);
      } catch {
        setMatches([]);
      } finally {
        setLooking(false);
      }
    },
    [canSearch],
  );

  /**
   * The lookup happens as soon as the number is complete, not on blur: staff
   * often type the phone last after the name, and a blur-only check meant the
   * saved addresses never appeared at all for them.
   */
  React.useEffect(() => {
    if (!canSearch) return;
    if (!isValidPhone(phone)) return;
    if (lookedUpPhone === phone) return;
    const timer = setTimeout(() => void lookupPhone(phone), 320);
    return () => clearTimeout(timer);
  }, [phone, canSearch, lookedUpPhone, lookupPhone]);

  /*
   * Delivery history (Steadfast + our own orders) for an ENTERED number.
   *
   * - Armed only by typing/picking: a number merely displayed (edit order,
   *   exchange prefill) never triggers the external check on its own.
   * - Debounced like the customer lookup, deduplicated by canonical phone +
   *   store in a per-session cache (formatting changes, blur and re-renders
   *   reuse the cached result), and generation-guarded so a slow response
   *   for an older number can never overwrite the current one.
   * - Manual retry only (button in the UI); failures are never auto-retried.
   */
  const [history, setHistory] = React.useState<(DeliveryHistoryView & { key: string }) | null>(null);
  const [historyAttempt, setHistoryAttempt] = React.useState(0);
  const historyCacheRef = React.useRef(new Map<string, Extract<DeliveryHistoryView, { status: 'done' }>['result']>());
  const historyGenerationRef = React.useRef(0);
  const historyInFlightRef = React.useRef<string | null>(null);
  const phoneEnteredRef = React.useRef(false);
  const historyKey = React.useMemo(() => {
    if (!checkDeliveryHistory || !storeId) return null;
    const canonical = normalizePhone(phone);
    return canonical && isValidPhone(canonical) ? `${storeId}|${canonical}` : null;
  }, [checkDeliveryHistory, storeId, phone]);

  // Address analysis (see `address-analysis.tsx`): the manual paths — blur
  // after a change, or the explicit button — plus LIVE matching while the
  // user types or pastes (6+ normalized characters, debounced, purely local).
  // Accept applies the suggested (district, area) pair through the same
  // onChange contract the rest of the panel uses; the address text itself is
  // never touched, and dismissed pairs do not reopen.
  const analysis = useAddressAnalysis({ address, district, area: upazila });
  const handleAnalysisAccept = React.useCallback(
    (patch: { district: string; area?: string; clearArea?: boolean }) => {
      onChange('deliveryDistrict', patch.district);
      if (patch.area !== undefined) onChange('deliveryUpazila', patch.area);
      else if (patch.clearArea) onChange('deliveryUpazila', '');
    },
    [onChange],
  );

  React.useEffect(() => {
    if (!historyKey || !phoneEnteredRef.current) return;
    const cached = historyCacheRef.current.get(historyKey);
    if (cached) {
      setHistory((current) => (current?.key === historyKey && current.status === 'done' ? current : { key: historyKey, status: 'done', result: cached }));
      return;
    }
    if (historyInFlightRef.current === historyKey) return;
    const generation = ++historyGenerationRef.current;
    const timer = setTimeout(() => {
      if (historyGenerationRef.current !== generation) return;
      historyInFlightRef.current = historyKey;
      setHistory({ key: historyKey, status: 'loading' });
      const separator = historyKey.indexOf('|');
      const keyStoreId = historyKey.slice(0, separator);
      const keyPhone = historyKey.slice(separator + 1);
      void (async () => {
        try {
          const result = await checkOrderPhoneDeliveryHistoryAction({ storeId: keyStoreId, phone: keyPhone });
          if (historyGenerationRef.current !== generation) return;
          if (result.ok) {
            historyCacheRef.current.set(historyKey, result.data);
            setHistory({ key: historyKey, status: 'done', result: result.data });
          } else {
            setHistory({
              key: historyKey,
              status: 'failed',
              message: 'Delivery history could not be loaded.',
              retryable: true,
            });
          }
        } catch {
          if (historyGenerationRef.current !== generation) return;
          setHistory({
            key: historyKey,
            status: 'failed',
            message: 'Delivery history could not be loaded.',
            retryable: true,
          });
        } finally {
          if (historyInFlightRef.current === historyKey) historyInFlightRef.current = null;
        }
      })();
    }, 320);
    return () => {
      clearTimeout(timer);
      // Invalidate any response still in flight for the previous key.
      if (historyGenerationRef.current === generation) historyGenerationRef.current += 1;
    };
  }, [historyKey, historyAttempt]);

  const retryDeliveryHistory = React.useCallback(() => {
    if (!historyKey) return;
    // A failed Steadfast leg inside a cached result must be re-checkable too.
    historyCacheRef.current.delete(historyKey);
    historyInFlightRef.current = null;
    setHistoryAttempt((attempt) => attempt + 1);
  }, [historyKey]);

  const foundViaPhone = matches ?? [];
  const profile = selectedCustomer ?? foundViaPhone[0] ?? null;
  // The first profile on the number is used for the card, but every profile's
  // addresses are offered — one person can have been entered twice by mistake
  // and their history is still theirs.
  const addressChoices: Array<AddressChoice & { customerId: string; customerName: string; isDefault: boolean }> = [];
  for (const match of selectedCustomer ? [selectedCustomer, ...foundViaPhone.filter((entry) => entry.id !== selectedCustomer.id)] : foundViaPhone) {
    for (const entry of match.addresses) {
      addressChoices.push({
        ...entry,
        customerId: match.id,
        customerName: match.name,
        isDefault: entry.isDefault,
      });
    }
  }
  const currentAddressMatches = addressChoices.some(
    (choice) => choice.addressLine === address && choice.district === district && (choice.upazila ?? '') === upazila,
  );
  const upazilaOptions = findDistrict(district)?.upazilas.length ?? 0;

  const applyAddress = (choice: AddressChoice & { customerId: string }) => {
    const match = [selectedCustomer, ...foundViaPhone].find((entry) => entry?.id === choice.customerId);
    if (match) onPick(match);
    onChange('deliveryAddress', choice.addressLine);
    onChange('deliveryDistrict', choice.district);
    onChange('deliveryUpazila', choice.upazila ?? '');
  };

  return (
    <div className="space-y-4">
      {/* ---------- Phone is the key -------------------------------------- */}
      <FieldRow>
        <FormField
          id="customerPhone"
          label="Customer phone"
          required={!detailsOptional}
          optionalLabel={detailsOptional ? '(optional)' : undefined}
          error={errors.customerPhone}
          description="Saved customers are matched automatically by phone number."
          hint={looking ? 'Looking for this number…' : undefined}
        >
          <PhoneTextInput
            id="customerPhone"
            autoComplete="tel"
            value={phone}
            onChange={(value) => {
              // Typing arms the delivery-history check; a merely displayed
              // number (edit/exchange/prefill) never does (see above). The
              // value arrives in English digits — Bengali numerals were
              // converted in the input itself.
              phoneEnteredRef.current = true;
              onChange('customerPhone', value);
            }}
            onBlur={(value) => void lookupPhone(value)}
            ariaDescribedBy={errors.customerPhone ? 'customerPhone-error' : undefined}
            className={cn(profile && 'pr-8')}
            trailing={
              <>
                {looking ? <Loader2 className="absolute right-2 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" /> : null}
                {!looking && profile ? <CheckCircle2 className="absolute right-2 top-1/2 size-4 -translate-y-1/2 text-success" /> : null}
              </>
            }
          />
        </FormField>
        <FormField id="customerName" label="Customer name" required={!detailsOptional} optionalLabel={detailsOptional ? '(optional)' : undefined} error={errors.customerName}>
          <Input id="customerName" autoComplete="name" value={name} onChange={(event) => onChange('customerName', event.target.value)} />
        </FormField>
      </FieldRow>

      {/* ---------- Who the number belongs to ----------------------------- */}
      {profile ? (
        <div className="rounded-lg border border-success/50 bg-success/5" role="status" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">
                  {profile.name}
                  <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{profile.code}</span>
                </p>
                <p className="break-words text-xs text-muted-foreground">
                  {formatPhone(profile.primaryPhone)}
                  {profile.altPhone ? ` / ${formatPhone(profile.altPhone)}` : ''} · {profile.orderCount} order
                  {profile.orderCount === 1 ? '' : 's'} · {profile.lastOrderAt ? formatRelative(profile.lastOrderAt) : 'no orders yet'}
                </p>
              </div>
            </div>
            {customerId ? (
              <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onClearCustomer}>
                <X className="size-3.5" /> Start fresh
              </Button>
            ) : (
              <Button type="button" size="sm" className="h-7 text-xs" onClick={() => onPick(profile)}>
                Use this customer
              </Button>
            )}
          </div>

          {/* ---------- Their saved addresses ----------------------------- */}
          {addressChoices.length > 0 ? (
            <div className="space-y-1.5 border-t border-success/30 px-3 py-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {addressChoices.length === 1 ? 'Saved address' : `${addressChoices.length} saved addresses`} — pick one or type a new one
              </p>
              <ul className="space-y-1">
                {addressChoices.map((choice) => {
                  const selected = currentAddressMatches && choice.addressLine === address && choice.district === district && (choice.upazila ?? '') === upazila;
                  return (
                    <li key={`${choice.customerId}-${choice.addressLine}-${choice.district}`}>
                      <button
                        type="button"
                        onClick={() => applyAddress(choice)}
                        aria-pressed={selected}
                        className={cn(
                          'flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors',
                          selected ? 'border-success bg-success/10' : 'bg-background hover:bg-accent',
                        )}
                      >
                        <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-medium">{choice.addressLine}</span>
                          <span className="block break-words text-xs text-muted-foreground">
                            {choice.upazila ? `${choice.upazila}, ` : ''}
                            {choice.district}
                            {choice.label ? ` · ${choice.label}` : ''}
                            {choice.isDefault ? ' · default' : ''}
                          </span>
                        </span>
                        {selected ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {canSearch && lookedUpPhone === phone && !profile && !looking ? (
        <p className="flex items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
          <UserPlus className="size-3.5" /> No saved customer for {formatPhone(phone)} — this will be a new one.
          {saveCustomer ? null : ' Tick "Save customer" below to keep them for next time.'}
        </p>
      ) : null}

      {/* ---------- Delivery history for the entered number --------------- */}
      {historyKey && history?.key === historyKey ? (
        <DeliveryHistory view={history.status === 'done' ? { status: 'done', result: history.result } : history} onRetry={retryDeliveryHistory} />
      ) : null}

      {/* ---------- Shared-number note (phone lookup only) ----------------- */}
      {canSearch && foundViaPhone.length > 1 ? (
        <div className="flex flex-wrap items-center">
          <Badge variant="warning" className="text-xs">
            {foundViaPhone.length} profiles share this number
          </Badge>
        </div>
      ) : null}

      {/* ---------- The delivery address itself --------------------------- */}
      <FieldRow>
        <FormField id="customerAltPhone" label="Alternate phone" optionalLabel="(optional)" error={errors.customerAltPhone}>
          <PhoneTextInput
            id="customerAltPhone"
            value={altPhone}
            onChange={(value) => onChange('customerAltPhone', value)}
          />
        </FormField>
        <FormField
          id="deliveryAddress"
          label={detailsOptional ? 'Address (optional)' : 'Delivery address'}
          required={!detailsOptional}
          optionalLabel={detailsOptional ? '(optional)' : undefined}
          error={errors.deliveryAddress}
          hint={addressChoices.length > 0 ? 'Pick a saved address above, or type a new one.' : undefined}
        >
          <Textarea
            id="deliveryAddress"
            autoComplete="street-address"
            rows={2}
            value={address}
            onChange={(event) => onChange('deliveryAddress', event.target.value)}
            onFocus={() => analysis.noteFocus(address)}
            onBlur={() => analysis.analyzeOnBlur(address)}
            placeholder="House, road, area"
          />
          <div className="mt-1">
            <CheckAddressButton onClick={() => analysis.analyzeNow(address)} disabled={!address.trim()} />
          </div>
        </FormField>
        <FormField
          id="deliveryDistrict"
          label="District"
          required={!detailsOptional}
          optionalLabel={detailsOptional ? '(optional)' : undefined}
          error={errors.deliveryDistrict}
          description="Searchable — type to narrow the 64 districts."
          hint={
            errors.deliveryDistrict || !district
              ? undefined
              : `${upazilaOptions} upazilas in ${findDistrict(district)?.division ?? ''}`.trim()
          }
        >
          <DistrictSelect
            id="deliveryDistrict"
            value={district}
            invalid={Boolean(errors.deliveryDistrict)}
            onChange={(value) => {
              onChange('deliveryDistrict', value);
              if (value !== district) onChange('deliveryUpazila', '');
            }}
          />
        </FormField>
        <FormField id="deliveryUpazila" label="Area/Thana" optionalLabel="(optional)" error={errors.deliveryUpazila} hint={district ? undefined : 'Pick a district first.'}>
          <UpazilaSelect id="deliveryUpazila" district={district} value={upazila} onChange={(value) => onChange('deliveryUpazila', value)} />
        </FormField>
        {/*
          The Delivery note field is deliberately not rendered. The order model,
          its server mapping and the API contract all still carry `deliveryNote`;
          the panel keeps the value in state and passes it straight through, and
          the order form sends an existing note back unchanged, so hiding the
          input can never blank a note that is already saved on an order.
        */}
      </FieldRow>

      <AddressAnalysisDialog
        open={analysis.open}
        onOpenChange={analysis.setOpen}
        address={address}
        currentDistrict={district}
        currentArea={upazila}
        onAccept={handleAnalysisAccept}
      />

      <AddressSuggestionDialog
        open={analysis.suggestionOpen}
        suggestion={analysis.suggestion}
        currentDistrict={district}
        currentArea={upazila}
        onAccept={() => analysis.acceptSuggestion(address, (patch) => handleAnalysisAccept(patch))}
        onDismiss={analysis.dismissSuggestion}
      />

      {!customerId ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={saveCustomer} onChange={(event) => onSaveCustomerChange(event.target.checked)} className="size-3.5 accent-primary" />
          Save this customer for next time (name, phone and this address)
        </label>
      ) : (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Plus className="size-3" />
          The order keeps its own address snapshot. A new or changed address here is saved to the customer profile so the next order starts with it.
        </p>
      )}
    </div>
  );
}
