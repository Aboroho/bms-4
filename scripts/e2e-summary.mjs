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

function firstLine(message, max = 220) {
  const line = String(message).split('\n').find((l) => l.trim()) ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function emit(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

function annotate(level, message) {
  console.log(`::${level}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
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
  for (const f of failures.slice(0, MAX_ANNOTATIONS)) {
    emit('');
    emit(`**FAILED** \`${f.file}\` — ${f.title}`);
    emit('```');
    emit(firstLine(f.error));
    emit('```');
    annotate('error', `${phase}: ${f.title} — ${firstLine(f.error)}`);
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
