'use client';

import * as React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { FieldHelp, FormField } from '@/components/shared/form-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { cn } from '@/lib/utils';

/** Numeric control with a unit suffix shown beside the input and an optional tooltip explanation. */
export function NumberControl({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  description,
  className,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  description?: string;
  className?: string;
}) {
  // The input keeps the raw text while editing, so clearing the field to type a
  // new number does not silently snap the value back to the minimum.
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => {
    setDraft((current) => (Number(current) === value ? current : String(value)));
  }, [value]);

  return (
    <FormField id={id} label={label} description={description} className={className}>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            if (next.trim() === '') return;
            const parsed = Number(next);
            if (Number.isFinite(parsed)) onChange(parsed);
          }}
          onBlur={() => {
            if (draft.trim() === '' || !Number.isFinite(Number(draft))) setDraft(String(value));
          }}
          className="tabular-nums"
        />
        {suffix ? <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span> : null}
      </div>
    </FormField>
  );
}

export function ColorControl({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <FormField id={id} label={label}>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="size-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
          aria-label={`${label} colour picker`}
        />
        <Input
          aria-label={`${label} hex value`}
          value={value}
          onChange={(event) => {
            const next = event.target.value;
            if (/^#[0-9a-fA-F]{0,6}$/.test(next)) onChange(next);
          }}
          className="font-mono text-xs"
          maxLength={7}
        />
      </div>
    </FormField>
  );
}

export function SelectControl<T extends string>({
  id,
  label,
  value,
  onChange,
  options,
  description,
  className,
}: {
  id: string;
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
  description?: string;
  className?: string;
}) {
  return (
    <FormField id={id} label={label} description={description} className={className}>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger id={id} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

export function TextControl({
  id,
  label,
  value,
  onChange,
  placeholder,
  maxLength,
  description,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  description?: string;
  className?: string;
}) {
  return (
    <FormField id={id} label={label} description={description} className={className}>
      <Input id={id} value={value} placeholder={placeholder} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );
}

export function TextareaControl({
  id,
  label,
  value,
  onChange,
  rows = 2,
  maxLength,
  description,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  maxLength?: number;
  description?: string;
  className?: string;
}) {
  return (
    <FormField id={id} label={label} description={description} className={className}>
      <Textarea id={id} value={value} rows={rows} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );
}

/** Single visibility switch with an accessible name. */
export function ToggleControl({
  id,
  label,
  checked,
  onChange,
  description,
  className,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  description?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3 rounded-lg border px-3 py-2', className)}>
      <div className="flex min-w-0 items-center gap-1">
        <Label htmlFor={id} className="cursor-pointer text-sm font-medium">{label}</Label>
        {description ? <FieldHelp id={`${id}-help`} label={label} description={description} /> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

/** Dense grid of independent field-visibility switches. */
export function ToggleGrid({
  items,
  label,
  className,
}: {
  items: { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void }[];
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('grid gap-2 sm:grid-cols-2', className)} role="group" aria-label={label}>
      {items.map((item) => (
        <label key={item.id} htmlFor={item.id} className="flex cursor-pointer items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="min-w-0 truncate">{item.label}</span>
          <Switch id={item.id} checked={item.checked} onCheckedChange={item.onChange} aria-label={item.label} />
        </label>
      ))}
    </div>
  );
}

/** Groups several root-level groups into a single accordion container. */
export function SettingsGroups({
  children,
  defaultValue,
}: {
  children: React.ReactNode;
  /** Groups expanded on first paint, e.g. the document's primary group. */
  defaultValue?: string[];
}) {
  return (
    <Accordion type="multiple" className="space-y-3" defaultValue={defaultValue}>
      {children}
    </Accordion>
  );
}

export function SettingsGroupItem({
  value,
  title,
  description,
  children,
}: {
  value: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <AccordionItem value={value} className="rounded-xl border bg-card px-4" data-testid={`settings-group-${value}`}>
      <AccordionTrigger className="hover:no-underline">
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{title}</span>
          {description ? <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{description}</span> : null}
        </span>
      </AccordionTrigger>
      <AccordionContent className="space-y-4">{children}</AccordionContent>
    </AccordionItem>
  );
}

export const FONT_OPTIONS = [
  { value: 'sans', label: 'Arial / Helvetica' },
  { value: 'system', label: 'System UI' },
  { value: 'serif', label: 'Georgia / Times' },
  { value: 'mono', label: 'Courier / monospace' },
  { value: 'condensed', label: 'Arial Narrow' },
] as const;

export const ALIGN_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
] as const;

export const WEIGHT_OPTIONS = [
  { value: '400', label: 'Normal (400)' },
  { value: '600', label: 'Semibold (600)' },
  { value: '700', label: 'Bold (700)' },
  { value: '800', label: 'Extra bold (800)' },
] as const;
