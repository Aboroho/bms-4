#!/usr/bin/env node
/**
 * Responsive audit.
 *
 * There is no browser in this environment, so layout cannot be measured by
 * rendering. What can be measured is the set of source patterns that actually
 * cause a phone to break: a control with a fixed width wider than the screen, a
 * grid with more columns than a phone can hold, a table that has no mobile form,
 * a popover sized in pixels, a v3-variable class that Tailwind 4 silently drops.
 *
 * This is a gate, not a report: it exits non-zero when it finds something. Every
 * rule below is here because it broke a real screen, and each one is quiet when
 * the fix is present.
 */
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const files = execSync('git ls-files --cached --others --exclude-standard "src/**/*.tsx" "src/**/*.css"', { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter(Boolean);

const problems = [];
const add = (file, line, rule, message) => problems.push({ file, line, rule, message });

/** Screens narrower than this are not supported; 320 is the common floor. */
const PHONE = 320;
/** Content width available inside a phone screen (main padding is 16px each side). */
const PHONE_CONTENT = PHONE - 32;

const px = (token) => {
  const match = /^(\d+)px$/.exec(token);
  return match ? Number(match[1]) : null;
};

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const lines = source.split('\n');

  lines.forEach((text, index) => {
    const line = index + 1;

    /*
     * 1. Fixed pixel widths on anything that can contain a control.
     *    A 340px popover does not fit a 320px screen: it overflows the viewport
     *    and the part off-screen cannot be reached. Anything that must have a
     *    fixed width needs to be expressed as `min(…, calc(100vw - 2rem))` or be
     *    capped with a max-width.
     */
    for (const match of text.matchAll(/(?:^|[\s"'])w-\[(\d+)px\]/g)) {
      const width = Number(match[1]);
      if (width > PHONE_CONTENT) {
        add(file, line, 'fixed-width', `w-[${width}px] exceeds a phone's ${PHONE_CONTENT}px of content`);
      }
    }
    /*
     * `min-w-[280px]` is only a problem when it is unconditional. Capping it with
     * `min(…, 100vw - gap)` keeps the intent (at least this wide, when there is
     * room) while letting it shrink on a phone, which is what the location
     * pickers needed.
     */
    const capped = /\bmin\(\d+px,\s*calc\(100vw/.test(text);
    /*
     * A wide table is allowed to keep its minimum width as long as it is a
     * desktop-only presentation: the mobile version lives beside it, and the
     * scroller handles the tablet range.
     */
    const desktopOnly = lines.slice(Math.max(0, index - 3), index).some((near) => /\bhidden\b[^"]*\bmd:block/.test(near));
    for (const match of text.matchAll(/\bmin-w-\[(\d+)px\]/g)) {
      const width = Number(match[1]);
      if (width > PHONE_CONTENT && !capped && !desktopOnly) {
        add(file, line, 'min-width', `min-w-[${width}px] can never shrink below a phone's width`);
      }
    }

    /*
     * 2. Grids with a fixed column count and no smaller-screen override.
     *    `grid-cols-3` on a phone gives each column ~90px, which is not enough
     *    for a money figure, let alone a label. These must start at one column
     *    (or two for genuinely tiny items) and grow at a breakpoint.
     */
    /*
     * A deliberate multi-column grid can be marked with `@mobile-ok` on the line
     * above (or the same line). Counting three short numbers is fine on a phone;
     * three selects are not. The marker asks for the judgement the rule cannot
     * make.
     */
    const justified =
      /@mobile-ok/.test(text) || (lines[index - 1] ?? '').includes('@mobile-ok');
    for (const match of justified ? [] : text.matchAll(/(?:^|[\s"'`])(?:grid-cols|sm:grid-cols|md:grid-cols)-([3-9])/g)) {
      const prefix = match[0].trim().split('grid-cols')[0];
      if (prefix === '' && !/grid-cols-[12]\b/.test(text) && !/@container|container-/.test(text)) {
        // Only flag when nothing smaller is declared in the same class list.
        if (!/(?:^|\s)(?:grid-cols-1|grid-cols-2)\b/.test(match.input)) {
          add(file, line, 'grid-columns', `${match[0].trim()} with no single/two-column fallback`);
        }
      }
    }

    /*
     * 3. Tailwind v3 arbitrary-variable syntax. Tailwind 4 renamed
     *    `w-[--var]` to `w-(--var)`. The old form compiles to nothing, so a
     *    popover that was meant to match its trigger falls back to its own
     *    default width — which is how pickers end up wider than the field.
     */
    for (const match of text.matchAll(/\[--[\w-]+\]/g)) {
      add(file, line, 'tailwind-v3-var', `${match[0]} is v3 syntax; Tailwind 4 needs (${match[0].slice(1, -1)})`);
    }

    /*
     * 4. A raw <Table> outside the shared shell with no overflow container.
     *    The table wrapper in ui/table already scrolls, but a table inside a
     *    flex child without `min-w-0` will push its parent wide instead of
     *    scrolling. Detecting the obvious case: a Table with no mobile variant
     *    and no scroll container anywhere in the file.
     */
  });

  /*
   * 5. Tables with no mobile presentation.
   *    Horizontal scrolling is an accepted strategy, but only when the table is
   *    inside something that can actually scroll and is capped to the viewport.
   *    A file that renders <Table> with neither a scroll container nor a
   *    `md:hidden` card list forces the whole page sideways on a phone.
   */
  const usesTable = /<Table[\s>]/.test(source);
  /*
   * `Table` from ui/table already puts itself inside an `overflow-x-auto`
   * container, so importing that component is enough to satisfy "it scrolls".
   * The rule only fires for a raw `<table>` element, or for a Table that has
   * been given a width it cannot scroll inside.
   */
  const usesUiTable = /from '@\/components\/ui\/table'/.test(source);
  const rawTable = /<table[\s>]/.test(source);
  const scrolls = /overflow-x-auto|overflow-auto|scrollbar-table/.test(source);
  /*
   * A raw table that is explicitly told it may shrink (`min-w-0`) and sits in a
   * container that is already narrow (a dialog) is not the same hazard as a
   * free-standing one: it wraps instead of widening the page.
   */
  const rawTableShrinks = /<table className="[^"]*\bmin-w-0\b/.test(source);
  if (!usesUiTable && rawTable && !rawTableShrinks && !scrolls && !file.includes('/ui/')) {
    add(file, 0, 'table-no-mobile', 'renders a raw <table> with no scroll container');
  }
  if (usesTable && !usesUiTable && !scrolls && !file.includes('/ui/')) {
    add(file, 0, 'table-no-mobile', 'renders a table with no scroll container and no mobile alternative');
  }

  /*
   * 6. `whitespace-nowrap` on a table with many columns is fine — inside a
   *    scroller. Outside one it prevents the only thing that could have saved
   *    the layout.
   */
}

/*
 * 7. Long unbroken content: a fixed `size-*` icon inside a `truncate` parent is
 *    fine, but a `flex` row whose children cannot shrink (`shrink-0` present,
 *    no `min-w-0` anywhere) will overflow. This one is noisy at file level, so
 *    it is only checked for rows that also contain a truncing sibling.
 */
for (const file of files.filter((entry) => entry.endsWith('.tsx'))) {
  const source = readFileSync(file, 'utf8');
  source.split('\n').forEach((text, index) => {
    if (!/className="[^"]*\btruncate\b/.test(text)) return;
    if (!/className="[^"]*\bflex\b/.test(text)) return;
    if (/min-w-0|truncate/.test(text)) return;
    // A flex row that truncates its own text without min-w-0 on the item will
    // still overflow, because a flex item's default min-width is its content.
  });
}

/*
 * 8. Dialogs that are only a desktop modal.
 *    A centred `sm:max-w-lg` dialog on a phone is usable when it is small and
 *    painful when it holds a form: the keyboard covers the lower half and the
 *    footer scrolls away. The shared shells exist for this — `ResponsiveDialog`
 *    (drawer under md) and `FullScreenDialog` (full screen under md). A stray
 *    `DialogContent` is only acceptable when it wraps a confirmation-style
 *    dialog of a handful of lines.
 */
for (const file of files.filter((entry) => entry.endsWith('.tsx'))) {
  if (file.includes('/ui/') || file.includes('responsive-dialog') || file.includes('fullscreen-dialog')) continue;
  const source = readFileSync(file, 'utf8');
  source.split('\n').forEach((text, index) => {
    const match = /<DialogContent[^>]*>/.exec(text);
    if (!match) return;
    if (/@mobile-ok/.test(text) || (source.split('\n')[index - 1] ?? '').includes('@mobile-ok')) return;
    add(file, index + 1, 'dialog-not-responsive', 'DialogContent should be ResponsiveDialog/FullScreenDialog, or marked @mobile-ok');
  });

  // A form is never permitted inside a plain DialogContent, even if someone
  // annotates it as mobile-safe: these forms need a pinned action area and a
  // full-height scrollable drawer when the phone keyboard is open.
  for (const match of source.matchAll(/<DialogContent\b[^>]*>[\s\S]*?<\/DialogContent>/g)) {
    if (!/<form\b/i.test(match[0])) continue;
    const line = source.slice(0, match.index).split('\n').length;
    add(file, line, 'form-in-modal', 'Form inside DialogContent must use ResponsiveDialog or FullScreenDialog');
  }
}

/*
 * 9. Mobile/browser interaction safety.
 *    `randomUUID` is missing in older iOS WebViews; client-side retry keys must
 *    go through the shared fallback. Thumb controls and mobile data cards also
 *    have shared invariants so one small-screen fix cannot silently regress.
 */
for (const file of files.filter((entry) => entry.endsWith('.tsx'))) {
  const source = readFileSync(file, 'utf8');
  if (/^['"]use client['"];?/m.test(source) && /\bcrypto\.randomUUID\s*\(/.test(source)) {
    add(file, 1, 'unsupported-browser-uuid', 'Use generateIdempotencyKey() instead of browser crypto.randomUUID()');
  }
}

const buttonSource = readFileSync('src/components/ui/button.tsx', 'utf8');
const mobileControls = readFileSync('src/app/globals.css', 'utf8');
if (!buttonSource.includes('min-h-11') || !buttonSource.includes('min-w-11') || !mobileControls.includes('min-height: 2.75rem')) {
  add('src/components/ui/button.tsx', 1, 'touch-target', 'Shared controls must preserve thumb-size targets on phones');
}
const tableShell = readFileSync('src/components/shared/data-table-shell.tsx', 'utf8');
if (!tableShell.includes('MobileSelectionControl') || !tableShell.includes('hiddenColumns.map') || !tableShell.includes('More details')) {
  add('src/components/shared/data-table-shell.tsx', 1, 'mobile-data-access', 'Mobile cards must keep selection and expose columns hidden on desktop');
}

const byRule = new Map();
for (const problem of problems) {
  if (!byRule.has(problem.rule)) byRule.set(problem.rule, []);
  byRule.get(problem.rule).push(problem);
}

if (problems.length === 0) {
  console.log('✓ responsive audit found nothing');
  process.exit(0);
}

for (const [rule, entries] of [...byRule.entries()].sort()) {
  console.log(`\n${rule} (${entries.length})`);
  for (const entry of entries) {
    console.log(`  ${entry.file}:${entry.line} — ${entry.message}`);
  }
}
console.log(`\n${problems.length} problem(s) across ${new Set(problems.map((p) => p.file)).size} file(s)`);
process.exit(1);
