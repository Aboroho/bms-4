#!/usr/bin/env node
/**
 * Summarise the E2E phase results for GitHub.
 *
 * Reads every phase's results.json under the artifacts root (one subdirectory
 * per Playwright phase — see scripts/e2e-browser.mjs) and reports, per phase:
 * passed / failed / flaky / skipped counts, then each failed test's title and
 * its first error.
 *
 * Output channels:
 *  - $GITHUB_STEP_SUMMARY: a markdown table plus the failure details, visible
 *    on the job page.
 *  - $E2E_SUMMARY_FILE (set by ci.yml): the same markdown, which the workflow
 *    then posts as a PR comment — readable via the API even where the raw
 *    step logs and artifacts cannot be downloaded from the runner's blob
 *    storage.
 *  - `::error` / `::notice` workflow commands: check-run annotations, which
 *    stay readable through the API even when the raw step logs cannot be
 *    downloaded from the runner's blob storage.
 *
 * ci.yml runs this on failure after the artifact upload. Locally it prints to
 * stdout only.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.E2E_ARTIFACTS_DIR_ROOT || '/tmp/bms-e2e-artifacts';
const MAX_ANNOTATIONS = 10;

function loadPhases() {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const file = join(root, entry.name, 'results.json');
      try {
        return { phase: entry.name, results: JSON.parse(readFileSync(file, 'utf8')) };
      } catch {
        return { phase: entry.name, results: null };
      }
    })
    .sort((a, b) => a.phase.localeCompare(b.phase));
}

/** Walk the suite tree and collect specs whose tests did not pass. */
function collectFailures(suites, failures) {
  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) {
      const failed = (spec.tests ?? []).filter((t) => t.status === 'unexpected' || t.expectedStatus === 'failed');
      if (failed.length > 0) {
        const firstError = failed
          .flatMap((t) => t.results ?? [])
          .map((r) => r.error?.message ?? r.errors?.map((e) => e.message).join('\n') ?? '')
          .find((m) => m);
        failures.push({ file: suite.file, title: spec.title, error: firstError ?? '(no error captured)' });
      }
    }
    collectFailures(suite.suites, failures);
  }
}

function stripAnsi(message) {
  return String(message).replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * Compact multi-line error for an annotation: the Playwright message's first
 * line names the assertion, and the lines after "Call log:" name the locator
 * that was actually polled — without them a failure cannot be pinpointed.
 * Kept under GitHub's ~1 KB annotation message limit.
 */
function compactError(message, maxChars = 180) {
  const lines = stripAnsi(message).split('\n').map((l) => l.trim()).filter((l) => l);
  const chosen = [];
  if (lines[0]) chosen.push(lines[0]);
  const locatorIndex = lines.findIndex((l) => /^locator:/i.test(l));
  if (locatorIndex >= 0) chosen.push(lines[locatorIndex]);
  const callIndex = lines.findIndex((l) => /^call log:/i.test(l));
  if (callIndex >= 0) chosen.push(lines[callIndex], lines[callIndex + 1] ?? '');
  if (chosen.length === 0) chosen.push(...lines.slice(0, 4));
  return chosen
    .filter((l) => l)
    .map((l) => (l.length > maxChars ? `${l.slice(0, maxChars)}…` : l))
    .join(' | ')
    .slice(0, 950);
}

function emit(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (process.env.E2E_SUMMARY_FILE) appendFileSync(process.env.E2E_SUMMARY_FILE, `${line}\n`);
}

function annotate(level, message) {
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}

/**
 * Playwright writes an error-context.md (the aria page snapshot at failure)
 * per failed test. It is the single most useful diagnostic for "locator never
 * became visible" failures and lives only on the runner — attach a trimmed
 * copy to the summary so the PR comment carries it.
 */
function failureSnapshots(phaseDir) {
  const dir = join(root, phaseDir);
  if (!existsSync(dir)) return [];
  const snapshots = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const contextPath = join(dir, entry.name, 'error-context.md');
    if (!existsSync(contextPath)) continue;
    const content = readFileSync(contextPath, 'utf8');
    // Skip the "# Instructions" preamble; keep the actual page snapshot.
    const snapshot = content.split('\n').filter((l) => l.trim() && !l.startsWith('#') && !l.startsWith('-')).join('\n').slice(0, 1500);
    if (snapshot) snapshots.push({ test: entry.name, snapshot });
  }
  return snapshots;
}

const phases = loadPhases();
if (phases.length === 0) {
  emit('## E2E results');
  emit('');
  emit(`No phase artifacts found under \`${root}\` — the orchestrator failed before the first Playwright phase wrote results (build, database boot, or seed failure).`);
  annotate('error', 'E2E produced no phase results.json — orchestrator failed before any Playwright phase ran');
  process.exit(0);
}

const summaryRows = [];
const totalFailures = [];

for (const { phase, results } of phases) {
  emit(`## E2E phase: ${phase}`);
  emit('');
  if (!results) {
    emit('`results.json` missing or unparsable — the phase crashed before the reporter wrote results.');
    annotate('error', `E2E phase ${phase}: results.json missing/unparsable (phase crashed)`);
    summaryRows.push(`| ${phase} | ? | ? | ? | ? |`);
    continue;
  }
  const s = results.stats ?? {};
  emit(`passed ${s.expected ?? 0} · failed ${s.unexpected ?? 0} · flaky ${s.flaky ?? 0} · skipped ${s.skipped ?? 0}`);
  const failures = [];
  collectFailures(results.suites, failures);
  totalFailures.push(...failures.map((f) => ({ phase, ...f })));
  const snapshots = failureSnapshots(phase);
  for (const f of failures.slice(0, MAX_ANNOTATIONS)) {
    emit('');
    emit(`**FAILED** \`${f.file}\` — ${f.title}`);
    emit('```');
    emit(stripAnsi(f.error).slice(0, 2000));
    emit('```');
    const slug = f.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    // Directory names are "<file>-<title-slug>-<project>", with each segment
    // truncated and hashed by Playwright — match on a shared prefix of the
    // title slug. Fallback: with exactly one failure in the phase, attach its
    // snapshots outright (the slugger's truncation defeats prefix matching).
    const matching = snapshots.filter((s) => s.test.includes(slug));
    const snapshot = matching[0] ?? (snapshots.length > 0 && failures.length === 1 ? snapshots[0] : undefined);
    if (snapshot) {
      emit('<details><summary>Page snapshot at failure</summary>');
      emit('');
      emit('```yaml');
      emit(snapshot.snapshot);
      emit('```');
      emit('</details>');
    }
    annotate('error', `${phase}: ${f.title} — ${compactError(f.error)}`);
  }
  if (failures.length > MAX_ANNOTATIONS) {
    annotate('error', `${phase}: ${failures.length} tests failed in total (only first ${MAX_ANNOTATIONS} annotated)`);
  }
  if ((s.unexpected ?? 0) === 0 && failures.length === 0) {
    annotate('notice', `${phase}: ${s.expected ?? 0} passed, 0 failed`);
  }
  summaryRows.push(`| ${phase} | ${s.expected ?? 0} | ${s.unexpected ?? 0} | ${s.flaky ?? 0} | ${s.skipped ?? 0} |`);
}

emit('');
emit('| Phase | Passed | Failed | Flaky | Skipped |');
emit('| --- | --- | --- | --- | --- |');
for (const row of summaryRows) emit(row);
void totalFailures;
