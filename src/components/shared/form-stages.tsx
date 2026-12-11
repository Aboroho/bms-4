'use client';

import * as React from 'react';
import { Check, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export type FormStage = {
  /** Id of the section element this stage points at. */
  id: string;
  label: string;
  hint?: string;
  /** Marks the stage complete — usually "this section has the data it needs". */
  done?: boolean;
  /** Marks the stage as needing attention, e.g. it holds a failed field. */
  error?: boolean;
};

/**
 * Step navigation for long, multi-stage forms.
 *
 * The sections stay on one page (nothing is hidden behind a Next button, so the
 * user keeps the whole picture), but the rail shows where they are, which parts
 * are already done, and which part has a problem — and every step is a jump
 * link, so a form error at the top is one click away from the summary at the
 * bottom.
 */
export function FormStages({ stages, className }: { stages: FormStage[]; className?: string }) {
  const [active, setActive] = React.useState(stages[0]?.id ?? '');

  React.useEffect(() => {
    const sections = stages
      .map((stage) => document.getElementById(stage.id))
      .filter((element): element is HTMLElement => Boolean(element));
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: '-96px 0px -55% 0px', threshold: [0, 0.25, 0.6] },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [stages]);

  const jump = (id: string) => {
    const section = document.getElementById(id);
    if (!section) return;
    const top = section.getBoundingClientRect().top + window.scrollY - 88;
    window.scrollTo({ top, behavior: 'smooth' });
    section.setAttribute('tabindex', '-1');
    section.focus({ preventScroll: true });
  };

  const activeIndex = Math.max(0, stages.findIndex((stage) => stage.id === active));

  return (
    <nav aria-label="Form sections" className={cn('sticky top-16 z-20 -mx-1 px-1', className)}>
      <ol className="scrollbar-thin flex items-center gap-1 overflow-x-auto rounded-xl border bg-card/95 p-1.5 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/80">
        {stages.map((stage, index) => {
          const isActive = stage.id === active;
          const state = stage.error ? 'error' : stage.done ? 'done' : isActive || index < activeIndex ? 'current' : 'todo';
          return (
            <li key={stage.id} className="flex min-w-0 flex-1 items-center gap-1">
              <button
                type="button"
                onClick={() => jump(stage.id)}
                aria-current={isActive ? 'step' : undefined}
                className={cn(
                  'group flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                  isActive ? 'bg-accent' : 'hover:bg-accent/60',
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums transition-colors',
                    state === 'error'
                      ? 'border-destructive bg-destructive/10 text-destructive'
                      : state === 'done'
                        ? 'border-success bg-success/10 text-success'
                        : isActive
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-muted-foreground/30 text-muted-foreground',
                  )}
                >
                  {state === 'error' ? <AlertCircle className="size-3.5" /> : state === 'done' ? <Check className="size-3.5" /> : index + 1}
                </span>
                <span className="min-w-0">
                  <span
                    className={cn(
                      'block break-words text-xs font-medium',
                      state === 'error' ? 'text-destructive' : isActive ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {stage.label}
                  </span>
                  {stage.hint ? <span className="hidden truncate text-[11px] text-muted-foreground sm:block">{stage.hint}</span> : null}
                </span>
              </button>
              {index < stages.length - 1 ? <span aria-hidden className="hidden h-px w-4 shrink-0 bg-border sm:block" /> : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
