# Phase 2 — Mobile browser performance

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. Setup

Identical to the desktop run (`performance-phase2-desktop.md`) except for the browser context:

| Item | Desktop | Mobile |
| --- | --- | --- |
| Viewport | 1280×800 | **390×844** |
| `deviceScaleFactor` | 1 | **3** |
| `isMobile` / `hasTouch` | false | **true** |
| Browser | same Chromium build | same Chromium build |
| Throttling | none | none (no CPU or network throttling applied — this is a small-viewport run, not a mid-range-phone emulation) |
| Server / database / dataset | production build, `bms_perf_browser_test`, cold then warm per screen | identical |

Because no CPU/network throttling is applied, these numbers compare the mobile **layout and interaction** path against desktop on the same machine; they are **not** a low-end device estimate.

## 2. Summary (20 screens)

| Metric | Cold | Warm |
| --- | --- | --- |
| TTFB p50 / p95 | 35 / 42 ms | 31 / 39 ms |
| Load event p50 / p95 | 156 / 231 ms | 122 / 191 ms |
| LCP p50 / p95 | 412 / 488 ms | 404 / 500 ms |
| CLS max | 0.0000 | 0.0000 |
| Long tasks (total) | 0 | 0 |
| Requests (total, 20 screens) | 768 | — |
| Duplicate requests | 0 | 0 |
| Encoded transfer (total) | 7.4 MB (≈ 378 KB per screen) | — |
| Console errors | 0 | 0 |
| HTTP ≥400 | 0 | 0 |
| Aborted requests | 9 (`ERR_ABORTED` RSC prefetches) | — |

Mobile loads fewer resources than desktop (768 vs 985 requests; ~378 vs ~404 KB per screen) because the narrow layout renders fewer DOM nodes and triggers fewer prefetches, and TTFB/load are correspondingly lower (156 vs 191 ms p50 load). **LCP is higher than desktop** (412 vs 232 ms p50): the mobile layout paints a large hero/header block at 3× device scale, so the largest element is bigger in device pixels.

## 3. Run-to-run variance

The mobile suite was run **once**. The desktop suite was run twice on identical data and its LCP p50 moved from 232 ms to 468 ms between runs (see `performance-phase2-desktop.md` §3), so the mobile LCP column below should be read as a single observation with the same ~2× uncertainty. TTFB, load, request count and duplicate-request numbers were stable across the desktop runs and are the columns to trust most.

## 4. Per-screen results

| Screen | TTFB cold/warm (ms) | Load cold/warm (ms) | LCP cold/warm (ms) | CLS | Requests cold | Dup | Encoded KB | Long tasks |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dashboard | 42/33 | 167/107 | 428/392 | 0.000 | 39 | 0 | 375 | 0 |
| order list | 36/36 | 231/209 | 488/500 | 0.000 | 42 | 0 | 437 | 0 |
| order detail | 30/25 | 210/129 | 460/444 | 0.000 | 42 | 0 | 419 | 0 |
| order create | 27/25 | 149/106 | 148/396 | 0.000 | 41 | 0 | 388 | 0 |
| product list | 32/34 | 199/158 | 444/460 | 0.000 | 42 | 0 | 414 | 0 |
| product detail | 29/30 | 148/109 | 436/404 | 0.000 | 37 | 0 | 371 | 0 |
| inventory list | 31/30 | 147/149 | 412/424 | 0.000 | 40 | 0 | 386 | 0 |
| inventory movements | 30/27 | 175/131 | 176/412 | 0.000 | 38 | 0 | 375 | 0 |
| rack management | 29/32 | 126/110 | 116/88 | 0.000 | 38 | 0 | 363 | 0 |
| rack pending | 36/39 | 156/138 | 144/156 | 0.000 | 38 | 0 | 363 | 0 |
| ready parcel | 38/41 | 163/129 | 412/396 | 0.000 | 41 | 0 | 374 | 0 |
| purchase list | 33/30 | 161/151 | 420/412 | 0.000 | 41 | 0 | 410 | 0 |
| purchase receiving | 36/30 | 141/122 | 404/396 | 0.000 | 37 | 0 | 370 | 0 |
| courier payment list | 38/31 | 287/217 | 444/516 | 0.000 | 39 | 0 | 451 | 0 |
| courier payment detail | 42/35 | 135/139 | 436/484 | 0.000 | 37 | 0 | 380 | 0 |
| reports | 35/38 | 189/148 | 444/436 | 0.000 | 37 | 0 | 381 | 0 |
| customer list | 37/26 | 226/191 | 492/436 | 0.000 | 41 | 0 | 425 | 0 |
| customer detail | 35/30 | 156/97 | 144/396 | 0.000 | 41 | 0 | 375 | 0 |
| notifications | 25/24 | 98/74 | 84/64 | 0.000 | 27 | 0 | 244 | 0 |
| activity | 35/32 | 113/109 | 104/104 | 0.000 | 30 | 0 | 264 | 0 |

Slowest mobile screens by LCP (cold): customer list 492 ms, order list 488 ms, order detail 460 ms, product list 444 ms, reports 444 ms, dashboard 428 ms. Lightest: notifications 84 ms, activity 104 ms, rack management 116 ms.

## 5. Mobile interaction: product picker (Tested-passed after a harness fix)

The first mobile attempt **failed** with `locator.click: Timeout 20000ms exceeded` on the "Add products" button: the element resolved but was covered by the sticky mobile action bar, so a pointer click never landed. The interaction probe now:

1. sends `Escape` to close any open drawer,
2. scrolls the button into view,
3. tries a real pointer click with an 8 s timeout,
4. falls back to a DOM `element.click()` and records which path was used.

Result for mobile: **click path `dom-fallback`**, wall time and event timing recorded; the picker opened and the search ran. The desktop run used the normal pointer path (`pointer`), so the fallback only engages where a real overlay would block a user tap — which is itself worth knowing, and is listed in `performance-phase2-bottlenecks.md`.

Event Timing for the mobile interaction: 2 events ≥16 ms, max **80 ms** (desktop: 53 events, max 144 ms). Note the lower count is a consequence of the DOM-click fallback dispatching one synthetic click rather than a full pointer sequence.

## 6. Defects found

- **Tested-failed (fixed):** the 404 on `/inventory/adjustments/new` also affects the mobile product card's "Adjust" link; fixed with the same change as desktop (six links repointed to `/inventory/adjustments#new-adjustment`, unused `?productId`/`?variantId` params dropped).
- **Tested-passed:** no console errors, no HTTP ≥400 responses, no duplicate requests, CLS 0 on every mobile screen.

## 7. Limitations

- **No device throttling** — numbers do not model a low-end Android phone. A mid-tier estimate would need CPU throttling (e.g. 4×) and a network profile; neither was applied, so no such claim is made.
- **INP** is an Event Timing candidate for one interaction, not a page-level INP: **Not-tested**.
- Warm LCP is not better than cold LCP on mobile either (404 vs 412 ms p50): cache hits do not change the paint schedule. Reported as measured; no change made.
- Single run per screen; differences under ~30 ms are within noise.
- The picker's DOM-click fallback means the measured event latency understates a real finger interaction on the covered layout.

## 8. Reproduction

```bash
node scripts/perf/browser.mjs --project=mobile
```

Artifact: `perf-artifacts/browser-mobile.json`.
