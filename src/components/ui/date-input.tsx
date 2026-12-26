'use client';

import * as React from 'react';
import { CalendarDays } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * A native `<input type="date">` with a real calendar button inside the field.
 *
 * Browsers disagree about the built-in picker indicator: Chromium draws one,
 * Safari and Firefox draw none, and where it draws it sits flush against the
 * border. Instead of depending on (or transparently overlaying) that
 * indicator, this renders one clear button inside the field, on the left,
 * which opens the native picker through `showPicker()` where supported and
 * falls back to focusing the input (whose own editor and picker stay one tap
 * away) where it is not. The button is a genuine, labelled control: visible,
 * clickable, and positioned clear of the typed value, which keeps its usual
 * padding.
 *
 * The native indicator is hidden by the `.date-input` CSS in favour of this
 * button; the input itself — keyboard behaviour, segment editing, screen
 * reader semantics — is a plain date input throughout.
 */
export const DATE_INPUT_CLASS = 'date-input pl-10';

function DateInput({ className, disabled, readOnly, ...props }: Omit<React.ComponentProps<'input'>, 'type'>) {
  const inputRef = React.useRef<HTMLInputElement>(null);

  // Callers (react-hook-form's `register`) also attach a ref through props;
  // fan the node out to both so form registration keeps working.
  const callerRef = (props as { ref?: React.Ref<HTMLInputElement> }).ref;
  const setRefs = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      if (typeof callerRef === 'function') callerRef(node);
      else if (callerRef && typeof callerRef === 'object') (callerRef as { current: HTMLInputElement | null }).current = node;
    },
    [callerRef],
  );

  const openPicker = () => {
    const input = inputRef.current;
    if (!input) return;
    try {
      input.showPicker();
    } catch {
      // showPicker unsupported here (or a dismissal raced us): focusing the
      // input brings up the native editor, picker affordance included.
      input.focus();
    }
  };

  // The caller's ref is consumed by setRefs above; keep it off the DOM input.
  const inputProps: Omit<React.ComponentProps<'input'>, 'type'> = { ...props };
  delete (inputProps as { ref?: React.Ref<HTMLInputElement> }).ref;

  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Open calendar"
        title="Open calendar"
        disabled={disabled || readOnly}
        onClick={openPicker}
        className="absolute left-1 top-1/2 z-10 grid size-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
      >
        <CalendarDays className="pointer-events-none size-4" aria-hidden />
      </button>
      <Input
        ref={setRefs}
        type="date"
        disabled={disabled}
        readOnly={readOnly}
        className={cn(DATE_INPUT_CLASS, className)}
        {...inputProps}
      />
    </div>
  );
}

export { DateInput };
