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

  const activeStage = stages[activeIndex];

  return (
    <nav aria-label="Form sections" className={cn('sticky top-16 z-20 -mx-1 px-1', className)}>
      {/*
        Phones get a progress rail, not a scroller. Five labels cannot share a
        390 px row without breaking words in half ("Custo / mer"), and a
        horizontally scrolling strip hides the later sections with nothing on
        screen to say they exist. Each segment is still a jump target.
      */}
      {/*
        The full step list needs about 560 px of min-content width. A 768 px
        tablet has a 260 px sidebar, which leaves 460 px for the form — enough
        to push the whole page 79 px sideways. The compact rail therefore
        covers everything below `lg`, the same breakpoint at which the fixed
        form-action bar disappears and the wide form layout starts.
      */}
      <div className="rounded-xl border bg-card/95 px-2 py-1.5 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/80 lg:hidden">
        <div className="flex items-stretch gap-1">
          {stages.map((stage, index) => {
            const state = stage.error ? 'error' : stage.done ? 'done' : stage.id === active ? 'current' : 'todo';
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => jump(stage.id)}
                aria-current={stage.id === active ? 'step' : undefined}
                aria-label={`${index + 1} of ${stages.length}: ${stage.label}${stage.error ? ', needs attention' : stage.done ? ', done' : ''}`}
                className="group flex min-h-11 min-w-0 flex-1 items-center"
              >
                <span
                  aria-hidden
                  className={cn(
                    'h-1.5 w-full rounded-full transition-colors',
                    state === 'error'
                      ? 'bg-destructive'
                      : state === 'done'
                        ? 'bg-success'
                        : state === 'current'
                          ? 'bg-primary'
                          : 'bg-border',
                  )}
                />
              </button>
            );
          })}
        </div>
        <p className="mt-1 flex min-w-0 items-baseline gap-1.5 px-0.5 text-xs">
          <span className="font-semibold tabular-nums text-foreground">
            Step {activeIndex + 1} of {stages.length}
          </span>
          <span className="min-w-0 truncate text-muted-foreground">{activeStage?.label}</span>
          {activeStage?.error ? (
            <span className="ml-auto flex shrink-0 items-center gap-1 font-medium text-destructive">
              <AlertCircle className="size-3.5" aria-hidden /> Fix
            </span>
          ) : null}
        </p>
      </div>

      <ol className="scrollbar-thin hidden flex-wrap items-center gap-1 rounded-xl border bg-card/95 p-1.5 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/80 lg:flex">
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
                    'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors',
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
                  {stage.hint ? <span className="hidden truncate text-xs text-muted-foreground sm:block">{stage.hint}</span> : null}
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
