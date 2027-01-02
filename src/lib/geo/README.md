# Bangladesh location data

`bd-locations.json` holds all 8 divisions, 64 districts and 494 upazilas/thanas
with English and Bengali names, generated from the MIT-licensed
[`bangladesh-geojson`](https://github.com/ifahimreza/bangladesh-geojson) package
(the generated file is committed so the app needs no runtime network or extra
dependency).

Shape:

```json
{
  "divisions": ["Barishal", "Chattogram", "..."],
  "districts": [
    {
      "en": "Bogura",
      "bn": "বগুড়া",
      "division": "Rajshahi",
      "upazilas": [{ "en": "Bogura Sadar", "bn": "বগুড়া সদর" }]
    }
  ]
}
```

Two deliberate corrections to the source:

1. Upazila names that still carried the pre-2018 district spelling were renamed
   (`Bogra Sadar` → `Bogura Sadar`, `Comilla Sadar` → `Cumilla Sadar`, and the
   same for Jessore, Chittagong, Barisal, Khagrachari, Lakshmipur, Netrokona and
   Jhalokati). A courier sheet has to agree with the district it prints next to.
2. `bd-locations.ts` maps the old and alternative spellings (Bogra, Comilla,
   Chittagong, Jessore, Cox's Bazar variants…) onto the official names, so old
   records still resolve and new ones are always stored one way.

To regenerate after a source update:

```bash
node -e "…"   # see the generation script in the commit that added this file
```

---

# Area/Thana layer and the address matcher

Two modules extend the official reference data with the way people actually
write delivery addresses. Both are pure data + pure functions: no network, no
database, no LLM — the database schema is NOT touched by any of this.

## The two layers of "Area/Thana"

One UI field (label: **Area/Thana**, stored in the existing
`deliveryUpazila` / `upazila` string props) holds either layer:

1. **Official upazilas/thanas** — the 492 distinct rows in
   `bd-locations.json`, derived at module load into `OFFICIAL_LOCATIONS`
   (`bd-areas.ts`). The source JSON repeats two Natore rows; derivation
   dedupes them, so counts here are 492, not the 494 raw rows.
2. **Curated delivery areas** — `CURATED_AREAS` in `bd-areas.ts`: city thanas,
   well-known neighbourhoods, zones and numbered sectors people type in
   addresses (Uttara + sectors, Mirpur + sections, Bashundhara R/A, Agrabad…).
   Dhaka district's OFFICIAL list is only Dhamrai, Dohar, Keraniganj, Nawabganj
   and Savar — the city thanas come from the curated layer, and they never need
   an official designation to be selectable. The internal `type`
   (`thana`/`upazila`/`metropolitan_area`/`neighbourhood`/`zone`/`sector`) is
   shown only as a small chip; there is no separate metro-area field.

The official-vs-locality distinction is provenance, not hierarchy: a curated
area carries its parent district like an upazila does, and relationships are
only ever curated facts — none are invented.

### Metropolitan police stations

Every currently recognized police station of all eight metropolitan police
organizations is represented as a `thana` entry with a `sourceRef` recording
the checked sources:

| Organization | Stations verified | Primary source |
|---|---|---|
| DMP (Dhaka) | 49 (+ Hatirjheel, Uttara East from 50-station rosters) | police.gov.bd Metropolitan Police page; dmp.gov.bd; cross-checked with a 2026-07 station directory and Wikipedia |
| CMP (Chattogram) | 16 | Wikipedia (2026-11); police.gov.bd; cmp.gov.bd |
| BMP (Barishal) | 4 | police.gov.bd; Wikipedia (2026-04) |
| KMP (Khulna) | 8 (+ Kotwali per Wikipedia's Khulna article) | police.gov.bd; mediabangladesh.net (2026-07) |
| RMP (Rajshahi) | 12 (Paba = official upazila) | observerbd.com (2018-02); dailycountrytodaybd.com (2025-07); rmp.gov.bd via station directory |
| SMP (Sylhet) | 6 (South Surma = upazila "Dakshin Surma") | smp.police.gov.bd About page |
| RPMP (Rangpur) | 6 | rpmp.gov.bd unit pages; Wikipedia; Dhaka Tribune (2018-09) |
| GMP (Gazipur) | 8 | gmp.gov.bd contact page; Wikipedia (Gazipur City Corporation) |

Two rules keep the picker honest:

1. A station whose name equals an official upazila of the SAME district is not
   repeated as a curated entry (South Surma → "Dakshin Surma" upazila; Paba →
   "Paba" upazila) — `areaOptionsForDistrict` also drops such duplicates as
   defense in depth, so no district ever shows duplicate options.
2. Mymensingh Metropolitan Police is NOT yet established (the city is still
   under Mymensingh District Police), so there is no MMP layer. BMP's
   Rupatali/Char Monai/Kashipur stations are proposed only, so they remain
   non-thana entries.

## Matching model (`bd-address-matcher.ts`)

`matchBangladeshAddress(address: string): AddressMatchResult` is a pure,
deterministic function. Pipeline:

normalization (Bengali digits → English, NFC, punctuation stripped, whitespace
collapsed, case-folded for matching) → candidate extraction (token n-gram
windows) → exact/alias matching against both indexes → fuzzy matching
(Levenshtein ratio gated by a Sørensen–Dice bigram check) → district inference
→ hierarchy validation → confidence → result.

Result statuses:

- `matched` — a confirmed area WITH its district (explicit in the text, or
  inferred from the area's unique parent). The hard rule: **a confirmed
  Area/Thana always carries its District**; the engine never returns an area
  alone, and never forces a locality into a district that is not its own.
- `district_only` — a district without any recognizable area; a valid result.
- `ambiguous` — the same locality name plausibly belongs to several districts
  (e.g. Khanpur in Narayanganj AND Jashore). The result lists every complete
  (district, area) candidate pair and resolves nothing. Pairs are never shown
  as isolated areas.
- `no_match` — nothing recognizable; nothing is invented.

Thresholds are deliberate product guarantees (see `FUZZY_CONFIRM_THRESHOLD`,
`FUZZY_VARIANT_THRESHOLD`, `CONFIRM_CONFIDENCE` in the matcher): do NOT lower
them to make the matcher match more. A spelling-variant area is capped below
the auto-accept confidence even when a district clue anchors it.

Known collision handled explicitly: "Sherpur" is a district AND an upazila of
Bogura. The matcher prefers the interpretation where the colliding name is the
area when another explicit district appears alongside it, and addresses
conventionally end with the district (last occurrence wins).

## Confidence and the UI

The analysis dialogue (`address-analysis.tsx`) is the only place the matcher
meets a form. It runs on blur-after-change or the "Check address" button —
never per keystroke — and every genuine analysis opens the dialogue on desktop
and mobile. "Accept suggestions" applies confident values only, as one
(district, area) pair; a district-only accept clears a stale area when the
district changes; ambiguous and no-match results offer no accept. "Keep current
values", closing, and Escape change nothing. The address text is never
modified, and intermediates (candidates, confidence, history) are never
persisted anywhere.

### Live matching (order customer panel)

When the hook receives `{ address, district, area }` (the order customer panel
does; the customer form stays manual-only), the same hook also matches while
the user types or pastes: once the normalized address reaches `LIVE_MIN_LENGTH`
(6) characters, `matchBangladeshAddress` runs after `LIVE_DEBOUNCE_MS` (250 ms)
of quiet — local only, cancelled on every newer value. Only a confident,
complete District → Area/Thana pair (`status === 'matched'`, confidence ≥
`CONFIRM_CONFIDENCE`, area not a spelling variant) opens the
`AddressSuggestionDialog` (desktop centred window / mobile full-screen), with
"Accept suggestion" and "Dismiss". Deduplication:

- The pair key `${district}/${area}` is remembered when shown; the SAME pair
  never reopens while typing continues, whether accepted or dismissed.
- A materially different pair has a different key and remains eligible.
- Clearing the address resets both suppression layers.
- Every suggestion snapshots the exact address it was computed from; if the
  address changed before acceptance, the suggestion is discarded as stale and
  the form is untouched.
- The live popup and the manual dialogue never render simultaneously, and
  blur-after-change skips the manual dialogue when the live matcher already
  presented the identical result for that exact address. The Check address
  button always analyzes, regardless of any dismissal.

## Validators

`locationBelongsTo(district, name)` (`bd-areas.ts`) accepts an official upazila
OR a curated area (canonical English name, alias or Bengali name — so a
free-typed "Bashundhara R/A" survives too). `normalizeDeliveryLocation`
(orders) and `customerAddressSchemaValidated` (customers) use it, so curated
areas are no longer silently stripped on save. Values belonging to neither
layer are still dropped, and a free-typed value with an unknown district is
still preserved as-is — no existing rule weakens.

## Maintaining the data

- **Adding an area**: append an entry to `CURATED` in `bd-areas.ts` with a
  stable `id`, canonical `en` (this exact string becomes the stored value), a
  `bn` name when one is in common use, `aliases` users actually type, its
  `district` (must exist in `bd-locations.json`), a `type`, and that's it —
  provenance is attached automatically. A curated name must never shadow a
  district name; a unit test and a module-load guard both fail loudly if it
  does.
- **Aliases**: add to the entry's `aliases` (areas) or `DISTRICT_ALIASES`
  (district spellings in `bd-locations.ts`). Aliases are matching/search keys
  only — the canonical `en` is always what gets stored.
- **Bengali**: data is stored precomposed (য়/ড়); search and matching fold
  decomposed input, so both keyboard forms find the same entry. Bengali digits
  (১০) are converted before matching, so মিরপুর ১০ and Mirpur 10 resolve alike.
- **Coverage honesty**: the curated list is deliberately open-ended and NOT an
  exhaustive gazetteer; it grows as real addresses demand it.

## Running the tests

```bash
npx vitest run tests/unit/bd-address-matcher.test.ts tests/unit/bd-location-validation.test.ts tests/unit/bd-locations.test.ts --config vitest.config.ts   # engine + validation + metro coverage
npx vitest run tests/ui/location-selects.test.tsx tests/ui/address-analysis.test.tsx --config vitest.ui.config.mts                                        # picker + manual/live dialogues
```
