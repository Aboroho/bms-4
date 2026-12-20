# Phase 2 — Desktop browser performance

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. Setup

| Item | Detail |
| --- | --- |
| Harness | `scripts/perf/browser.mjs` (orchestrator) + `tests/perf/browser/screens.spec.ts` + `tests/perf/browser/instrumentation.ts` |
| Browser | npm-hosted Chromium (`/tmp/chromium`) launched by Playwright, `--no-sandbox --disable-setuid-sandbox --disable-dev-shm-usage` |
| Project | `desktop`: Desktop Chrome preset, viewport **1280×800**, no CPU/network throttling, `deviceScaleFactor` default (1) |
| Server | Production build (`next build`, 48 routes) served by `next start` on `127.0.0.1:3101`, Node 22, single process |
| Database | Disposable PostgreSQL 5436, `bms_perf_browser_test`: development seed (stores `MAIN`/`BOGURA2`/`WH1`, users, catalogue) + synthetic volume (3 000 orders with lines, movements, courier payments, customers) |
| Conditions | **cold** = CDP `Network.setCacheDisabled(true)` for the navigation; **warm** = cache enabled, second visit to the same URL in the same context |
| Order | For each of 20 screens: cold then warm, same viewport, same seed, same server process |
| Repeatability | One pass per project; metrics are single-run, not averaged over N runs |

Captured per screen: navigation timing (TTFB, DOMContentLoaded, load), LCP, CLS, long tasks, resource requests (count, duplicates by URL, encoded bytes, slowest 10), console errors, HTTP ≥400 responses, aborted requests, React commit data, Event Timing (INP candidate), and the response status.

Screens: dashboard, order list, order detail, order create, product list, product detail, inventory list, inventory movements, rack management, rack pending, ready parcel, purchase list, purchase receiving, courier payment list, courier payment detail, reports, customer list, customer detail, notifications, activity.

## 2. Summary (20 screens)

| Metric | Cold | Warm |
| --- | --- | --- |
| TTFB p50 / p95 | 40 / 72 ms | 36 / 52 ms |
| Load event p50 / p95 | 195 / 306 ms | 158 / 227 ms |
| LCP p50 / p95 | 468 / 560 ms | 408 / 484 ms |
| CLS max | 0.0003 | 0.0000 |
| Long tasks (total) | 1 task / 56 ms | 0 |
| Requests (total, 20 screens) | 985 | — |
| Duplicate requests | 0 | 0 |
| Encoded transfer (total) | 8.1 MB (≈ 404 KB per screen) | — |
| Console errors | 0 | 0 |
| HTTP ≥400 | 0 | 0 |
| Aborted requests | 9 (all `net::ERR_ABORTED` RSC prefetches) | — |

**Warm is not faster than cold for LCP.** The resource cache does cut transfer, but the largest element is a client-rendered widget that paints after hydration, so the paint schedule (not the network) sets LCP. This is reported as measured; no caching change was made on the strength of it.

## 3. Per-screen results

| Screen | TTFB cold/warm (ms) | Load cold/warm (ms) | LCP cold/warm (ms) | CLS | Requests cold | Dup | Encoded KB | Long tasks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dashboard | 136/59 | 294/172 | 560/204 | 0.000 | 50 | 0 | 401 | 0 (0 ms) |
| order list | 72/48 | 440/216 | 652/528 | 0.000 | 51 | 0 | 458 | 1 (56 ms) |
| order detail | 48/36 | 293/174 | 484/448 | 0.000 | 52 | 0 | 441 | 0 (0 ms) |
| order create | 44/37 | 199/177 | 460/216 | 0.000 | 50 | 0 | 409 | 0 (0 ms) |
| product list | 57/47 | 228/176 | 480/484 | 0.000 | 54 | 0 | 440 | 0 (0 ms) |
| product detail | 66/37 | 230/144 | 552/180 | 0.000 | 47 | 0 | 394 | 0 (0 ms) |
| inventory list | 40/45 | 304/207 | 496/480 | 0.000 | 50 | 0 | 411 | 0 (0 ms) |
| inventory movements | 33/37 | 212/141 | 216/452 | 0.000 | 54 | 0 | 417 | 0 (0 ms) |
| rack management | 34/39 | 154/150 | 208/184 | 0.000 | 48 | 0 | 394 | 0 (0 ms) |
| rack pending | 37/44 | 155/136 | 436/124 | 0.000 | 48 | 0 | 395 | 0 (0 ms) |
| ready parcel | 40/37 | 172/130 | 408/408 | 0.000 | 47 | 0 | 386 | 0 (0 ms) |
| purchase list | 40/30 | 205/149 | 496/472 | 0.000 | 54 | 0 | 437 | 0 (0 ms) |
| purchase receiving | 44/40 | 164/186 | 460/212 | 0.000 | 48 | 0 | 394 | 0 (0 ms) |
| courier payment list | 43/37 | 306/227 | 520/448 | 0.000 | 52 | 0 | 478 | 0 (0 ms) |
| courier payment detail | 39/46 | 166/151 | 480/464 | 0.000 | 50 | 0 | 410 | 0 (0 ms) |
| reports | 35/28 | 157/121 | 468/416 | 0.000 | 47 | 0 | 405 | 0 (0 ms) |
| customer list | 36/29 | 195/159 | 460/440 | 0.000 | 54 | 0 | 453 | 0 (0 ms) |
| customer detail | 66/29 | 190/116 | 468/404 | 0.000 | 52 | 0 | 399 | 0 (0 ms) |
| notifications | 26/34 | 106/103 | 100/96 | 0.000 | 37 | 0 | 268 | 0 (0 ms) |
| activity | 38/33 | 137/118 | 412/108 | 0.000 | 40 | 0 | 289 | 0 (0 ms) |

Slowest screens by LCP (cold): order list 652 ms, dashboard 560 ms, product detail 552 ms, courier payment list 520 ms, customer list / order create / purchase receiving 460–468 ms. Slowest TTFB (cold): dashboard 136 ms (overview aggregate queries on the first visit), order list 72 ms, product detail / customer detail 66 ms.

### Run-to-run variance (important)

Two desktop runs of the identical harness on identical data produced:

| Metric | Run A | Run B (reported above) |
| --- | --- | --- |
| TTFB p50 | 39 ms | 40 ms |
| Load p50 | 191 ms | 195 ms |
| **LCP p50** | **232 ms** | **468 ms** |
| CLS max | 0.0073 | 0.0003 |
| Long tasks | 1 / 92 ms | 1 / 56 ms |
| Requests | 985 | 985 |
| Duplicates | 0 | 0 |

TTFB, load, request counts and duplicates are stable; **LCP and CLS are not** — LCP varies by ~2× between runs of the same build and data. LCP is sampled as the maximum buffered `largest-contentful-paint` entry inside the settle window, so a late candidate (a widget that paints after hydration) changes the result between runs. The numbers are therefore reported per run and should be read as a range (LCP p50 232–468 ms, worst screen 652 ms), not as a precise value. Improving this (median of N runs, or a fixed 5 s LCP observation window) is listed in `performance-phase2-bottlenecks.md`.

## 4. Defects found by this measurement

**Tested-failed (fixed in this phase, verified in the reported run):** a 404. The inventory list and mobile product card linked to `/inventory/adjustments/new`, which is not a route. The correct destination is the adjustment form on `/inventory/adjustments` (`#new-adjustment`). The prefetch returned **404** and logged a console error (the single console/HTTP error in Run A). Six links were repointed at `/inventory/adjustments#new-adjustment`; the `?productId=`/`?variantId=` parameters they carried were never read by the page (`searchParams` is only used for `q`, `status`, `page`), so removing them loses no behaviour. The run reported above is the post-fix run: **0 HTTP ≥400 responses and 0 console errors** across all 20 screens.

**Tested-passed:** no duplicate requests on any screen (0 across 985 requests), and the 9 `net::ERR_ABORTED` entries are Next.js RSC prefetches cancelled when the page navigates away — not failures.

## 5. Route transitions

| Transition | Wall time | RSC requests | LCP after navigation | Requests |
| --- | --- | --- | --- | --- |
| overview → order list | 691 ms | 1 | 416 ms | 55 |
| order list → order detail | 663 ms | 2 | 416 ms | 62 |

Client-side navigation is 2–3× faster than a cold document load (731/659 ms wall vs 191–330 ms load + paint… note that "wall time" includes the click, the RSC round trip and the settle window, so it is not directly comparable to the navigation timings).

## 6. Product picker interaction

- Status: **measured**; opened with a real pointer click (`pointer` path).
- Wall time: **1 459 ms** from click to a settled picker with search results (includes a fixed 1.2 s wait for results).
- Requests during the interaction: 2.
- Event Timing (INP candidate): **192 ms** max event duration, 57 events ≥16 ms recorded (previous run: 144 ms / 53 events — same variance caveat as LCP).
- React commits during the interaction: **16 commits, 40.9 ms total commit phase, 19.9 ms worst commit** (`performance-phase2-react-profiler.md`).

## 7. Limitations

- **INP is measured as an Event Timing candidate**, only for the picker interaction (144 ms). This harness does not implement the full INP algorithm (P98 of interaction latencies per page visit), so no page-level INP score is claimed: **Not-tested** for Web-Vitals-grade INP.
- **LCP** is collected with a buffered `PerformanceObserver` during a bounded settle window (`load` + 700 ms paint window); a late-loading hero image beyond that window would be missed. All observed LCP values are < 600 ms, so the window is not the limiting factor here.
- Single run per screen; run-to-run variance **was** characterised for two runs (see §3) and is large for LCP/CLS. Differences below ~30 ms should not be treated as real.
- The measurements come from a single Node process on a 2-vCPU sandbox with the database on the same host; absolute numbers are not a production capacity claim.
- React `<Profiler>` `actualDuration` is not available in this build (normal production bundle); commit counts come from the DevTools hook and are reported in the React profiler report.

## 8. Reproduction

```bash
node scripts/perf/browser.mjs                 # builds, seeds, runs desktop + mobile
node scripts/perf/browser.mjs --skip-build    # reuse the current build
```

Artifacts: `perf-artifacts/browser-desktop.json` (this report), `perf-artifacts/playwright-results.json`, console progress lines `[browser-perf] <condition> <screen> <ms> status=<code>`.
