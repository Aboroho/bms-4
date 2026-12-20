# Phase 2 — React Profiler report

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. What could be measured, and what could not

Two mechanisms were built:

1. **`<Profiler onRender>` probe** (`src/components/perf/perf-profiler.tsx`, mounted by `src/app/layout.tsx` only when `NEXT_PUBLIC_PERF_PROFILER=1`). It records `actualDuration`, `baseDuration` and per-component aggregates on `window.__BMS_PROFILER__`. The orchestrator can build React's **profiling** entry (`next.config.ts` maps `react-dom$` → `react-dom/profiling` when the flag is set, `scripts/perf/browser.mjs --profiler`).
2. **DevTools-hook commit capture** (`installCommitProfiler` in `tests/perf/browser/instrumentation.ts`). React's production build talks to `window.__REACT_DEVTOOLS_GLOBAL_HOOK__` when a hook exists before the bundle loads. The hook counts every commit and times the commit phase (start of `onCommitFiberRoot` → `onPostCommitFiberRoot`).

Result of trying both:

| Mechanism | Outcome |
| --- | --- |
| Profiler `onRender` in a **normal** production build | **Not available** — React strips the callback from non-profiling production bundles. `react: null` on all 40 screen results. |
| Profiler `onRender` in a **profiling** build (`react-dom/profiling`) | **Not-tested successfully** — the profiling bundle compiled and served, but `window.__BMS_PROFILER__` was never created, so no `actualDuration` data exists. The profiling build path is left in place (`--profiler`) but is **not** the source of any number below. |
| DevTools-hook commit capture, normal production build | **Tested-passed** — commits and commit-phase durations on every screen, both transitions and the picker interaction. This is the data reported here. |

So: **commit counts and commit-phase durations are measured; render durations and component trees are Not-tested.** No claim about "expensive components" is made from data that does not exist; the analysis below stays within what the hook measured and what the source shows.

## 2. Method

- Production build (`next build`), `next start` on `127.0.0.1:3101`, disposable PostgreSQL with the standard performance seed (3 000 orders), desktop project (1280×800), cache disabled per navigation ("cold").
- The commit probe is installed as a Playwright init script before any application code loads; the store is reset before each navigation, transition and interaction, and read after the bounded settle window (`load` + 700 ms).
- "Commit phase" here is the interval from `onCommitFiberRoot` to `onPostCommitFiberRoot`: mutation + layout effects. **Render phase is not included** (React only exposes that in a profiling build). Long tasks and Event Timing from the browser run are used as the independent cost signal for the render path.

## 3. Per-screen results (cold load, desktop)

| Screen | Commits | Commit-phase total (ms) | Worst commit (ms) | Long tasks |
| --- | --- | --- | --- | --- |
| order detail | 20 | 2.5 | 0.9 | 0 |
| order create | 20 | 9.8 | 7.8 | 0 |
| product detail | 17 | 4.0 | 2.5 | 0 |
| order list | 15 | 10.0 | 5.6 | 1 (56 ms) |
| ready parcel | 15 | 3.1 | 2.3 | 0 |
| customer list | 15 | 2.8 | 1.2 | 0 |
| customer detail | 15 | 2.8 | 1.8 | 0 |
| inventory movements | 14 | 1.1 | 0.7 | 0 |
| purchase receiving | 14 | 5.4 | 4.7 | 0 |
| courier payment list | 14 | 9.0 | 7.5 | 0 |
| courier payment detail | 14 | 2.1 | 1.3 | 0 |
| product list | 13 | 1.0 | 0.7 | 0 |
| inventory list | 13 | 1.8 | 0.9 | 0 |
| purchase list | 13 | 1.1 | 0.7 | 0 |
| reports | 13 | 1.8 | 0.9 | 0 |
| activity | 13 | 6.7 | 4.9 | 0 |
| dashboard | 12 | 4.2 | 3.2 | 0 |
| rack pending | 12 | 5.8 | 4.2 | 0 |
| rack management | 11 | 9.3 | 6.7 | 0 |
| notifications | 11 | 7.8 | 7.0 | 0 |

| Aggregate | Value |
| --- | --- |
| Commits per cold screen | 11–20 (median 14) |
| Commit-phase total per screen | 1.0–10.0 ms |
| Worst single commit | 7.8 ms (order create) |
| Total commit-phase time across 20 screens | ≈ 92 ms |

## 4. Route transitions

| Transition | Commits | Commit-phase total (ms) |
| --- | --- | --- |
| overview → order list | 8 | 3.8 |
| order list → order detail | 10 | **20.7** |

The order-list → order-detail transition is the most expensive commit sequence measured: 10 commits, 20.7 ms of commit phase. That is still only one to two frames at 60 Hz, and the transition's LCP after navigation was 416 ms (dominated by the RSC round trip and paint, not the commit).

## 5. Product picker interaction (the expensive interaction)

| Metric | Value |
| --- | --- |
| Commits | **16** |
| Commit-phase total | **40.9 ms** |
| Worst commit | **19.9 ms** |
| Other commits in the sequence | 12.4 ms, then eight commits below 4 ms |
| Event Timing (INP candidate) | 192 ms max event |
| Wall time (click → settled results) | 1 459 ms (includes a fixed 1.2 s wait) |

This is the one place where the interaction produces a visible commit burst: opening the picker, focusing the search field, the debounced search result render and the list hydration each commit, and two of those commits cost 12–20 ms. Event Timing independently shows a 192 ms event, so the picker is genuinely the heaviest interaction in the audited set.

## 6. Analysis against the requested questions

| Question | Answer from the data |
| --- | --- |
| Expensive components | **Not-tested** — no component-level durations exist in a production build. The profiling build did not produce `onRender` data, so no component is named. |
| Repeated commits from unrelated state | **Partially tested.** Cold loads commit 11–20 times with nearly all commits sub-millisecond; the count is consistent with hydration waves (one per client island) rather than a loop. One transition (order list → detail) and one interaction (picker) produce measurable commit bursts (20.7 ms and 40.9 ms). Without render durations, attributing those bursts to specific state is not possible from this data. |
| Oversized re-rendering subtrees | **Not-tested** (needs the component tree/profiling data). |
| Render-time heavy computation | **Not-tested directly**; the independent signals (long tasks: 1 task of 56 ms across all 20 cold screens; Event Timing: 192 ms worst on the picker) bound the problem — there is no rendering hot spot large enough to appear as a long task on any screen load. |
| Unstable props/callbacks | **Not-tested** — requires the Profiler tree. |
| Large DOM lists | **Bound, not counted.** The order list and inventory list render paginated rows (page sizes 25/30); their commit phases are 10.0 ms and 1.8 ms, so list size is not currently producing visible commit cost. DOM node counts were not captured. |

## 7. Decision: no React change made

The user constraint is to optimise only demonstrated problems and not to memoise indiscriminately. What is demonstrated:

- No cold screen load spends more than 10 ms in the commit phase across 11–20 commits.
- Only one screen load produces a long task (order list, 56 ms) and one interaction produces a 192 ms event (the picker).

That is not evidence that a particular component, prop or subtree is wasting work. Adding `memo`/`useCallback`/virtualisation on this basis would be speculative, and would risk the mobile interactions and accessibility the task requires to be preserved. **No React code was changed for performance in this phase.**

Recorded follow-ups (see `performance-phase2-bottlenecks.md`):

1. Make the profiling build actually record `onRender` (the current profiling entry serves but the probe never initialises), so `actualDuration` and the component tree become available for the picker and the order-detail transition.
2. Capture DOM node counts per screen to test the "large DOM list" question directly.
3. Instrument the picker interaction with `performance.mark`/`measure` around the search debounce so the 192 ms event can be attributed without a profiling build.

## 8. Reproduction

```bash
# commit capture (works in the normal production build)
node scripts/perf/browser.mjs --project=desktop
# → perf-artifacts/browser-desktop.json, field screens[].metrics.commits

# profiling build attempt (compiles, but does not produce onRender data today)
node scripts/perf/browser.mjs --profiler --project=desktop
# → perf-artifacts/browser-desktop-profiler.json
```
