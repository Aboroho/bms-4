/**
 * `matchBangladeshAddress` — local, deterministic Bangladesh address matcher.
 *
 * Free-text address in → { District, Area/Thana } out. No LLM, no API, no
 * network, no database, no GPU — a pure function over the static datasets in
 * `src/lib/geo` (official `bd-locations.json` + curated `bd-areas.ts`). Safe
 * to call from anywhere (server actions, validators, the analysis dialogue),
 * and unit-testable with zero UI imports.
 *
 * Pipeline: normalization → candidate extraction → exact/alias matching →
 * fuzzy matching (stricter thresholds than exact) → district inference →
 * hierarchy validation → confidence → result.
 *
 * Guarantees (mirroring the product spec):
 *  - A returned area ALWAYS carries its district (or the result is ambiguous
 *    with complete candidate pairs — never a lone area).
 *  - Ambiguity is reported, never guessed: with several equally valid
 *    (district, area) pairs the result lists every pair and resolves nothing.
 *  - The input address is never modified, and nothing here is persisted.
 */
import { DISTRICTS, searchAliasesForDistrict } from './bd-locations';
import { ALL_LOCATIONS, CURATED_AREAS, type BdArea } from './bd-areas';
import { bengaliToEnglishDigits } from '@/lib/validation/phone';

export type AddressMatchStatus = 'matched' | 'district_only' | 'ambiguous' | 'no_match';

/** Where a confirmed district came from. */
export type DistrictSource = 'explicit' | 'inferred_from_area';

/** How an area name was resolved. */
export type AreaSource = 'exact' | 'alias' | 'fuzzy' | 'spelling_variant';

export type DistrictMatch = {
  en: string;
  bn?: string;
  source: DistrictSource;
};

export type AreaMatch = {
  en: string;
  bn?: string;
  type: BdArea['type'];
  source: AreaSource;
};

/** One complete (district, area) candidate pair — areas are never shown alone. */
export type AddressCandidatePair = {
  district: { en: string; bn?: string };
  area: { en: string; bn?: string; type: BdArea['type'] } | null;
};

export type AddressMatchResult = {
  status: AddressMatchStatus;
  /** Confirmed district, when exactly one is determined. */
  district: DistrictMatch | null;
  /** Confirmed area — ALWAYS accompanied by a confirmed district. */
  area: AreaMatch | null;
  /** 0…1. Overall confidence of the confirmed part of the result. */
  confidence: number;
  /** Complete candidate pairs; non-empty only for `ambiguous`. */
  candidates: AddressCandidatePair[];
};

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/** Punctuation stripped before tokenizing (Bengali danda included). */
const PUNCTUATION = /[.,;:!?()[\]{}'"“”‘’/\\|<>@#%^*_+=~`\-–—।]+/g;

export function normalizeAddressText(input: string): string {
  return bengaliToEnglishDigits(input).normalize('NFC').replace(PUNCTUATION, ' ').replace(/\s+/g, ' ').trim();
}

function foldForMatch(input: string): string {
  return normalizeAddressText(input).toLowerCase();
}

// ---------------------------------------------------------------------------
// Indexes (built once from the static datasets; deterministic order)
// ---------------------------------------------------------------------------

type IndexedName = { key: string; value: string; bn?: string };

const districtIndex: IndexedName[] = [];
const districtNames = new Set<string>();

for (const district of DISTRICTS) {
  const bn = district.bn;
  const names = [district.en, ...searchAliasesForDistrict(district.en), ...(bn ? [bn] : [])];
  for (const name of names) {
    const key = foldForMatch(name);
    districtIndex.push({ key, value: district.en, bn });
    districtNames.add(key);
  }
}

type IndexedArea = { key: string; value: BdArea };

const areaIndex: IndexedArea[] = [];
for (const area of ALL_LOCATIONS) {
  const names = [area.en, ...(area.aliases ?? []), ...(area.bn ? [area.bn] : [])];
  for (const name of names) {
    areaIndex.push({ key: foldForMatch(name), value: area });
  }
}

// Curated names must never shadow a district name — a locality entry that
// collides with a district (e.g. calling a neighbourhood "Rajshahi") would let
// the area swallow the district clue. Official data CAN legitimately collide
// (Sherpur is a district AND an upazila of Bogura); the matcher resolves those
// by clue order instead of refusing them.
for (const area of CURATED_AREAS) {
  for (const name of [area.en, ...(area.aliases ?? [])]) {
    const key = foldForMatch(name);
    if (districtNames.has(key)) {
      throw new Error(`bd-address-matcher: curated area "${area.en}" (${area.district}) collides with district name "${name}"`);
    }
  }
}

// ---------------------------------------------------------------------------
// Candidate extraction — token n-gram windows over the normalized address
// ---------------------------------------------------------------------------

function ngrams(tokens: string[], max: number): { text: string; from: number; to: number }[] {
  const out: { text: string; from: number; to: number }[] = [];
  for (let size = max; size >= 1; size -= 1) {
    for (let start = 0; start + size <= tokens.length; start += 1) {
      const slice = tokens.slice(start, start + size);
      out.push({ text: slice.join(' '), from: start, to: start + size });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fuzzy matching — Levenshtein ratio + bigram (Dice) similarity
// ---------------------------------------------------------------------------

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = new Array<number>(b.length + 1);
  let current = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) previous[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, substitution);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[b.length];
}

/**
 * Fuzzy matching — Levenshtein ratio gated by bigram (Dice) similarity.
 * A candidate is only accepted when its normalized Levenshtein similarity
 * clears the threshold AND its character-bigram overlap confirms it. The
 * thresholds are deliberately strict; they are product guarantees — do not
 * lower them to make the matcher match more.
 */
function levenshteinRatio(a: string, b: string): number {
  const maxLength = Math.max(a.length, b.length);
  if (maxLength === 0) return 1;
  return 1 - levenshtein(a, b) / maxLength;
}

function bigrams(value: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < value.length - 1; i += 1) out.add(value.slice(i, i + 2));
  return out;
}

/** Sørensen–Dice coefficient over character bigrams. */
function bigramSimilarity(a: string, b: string): number {
  const gramsA = bigrams(a);
  const gramsB = bigrams(b);
  if (gramsA.size === 0 || gramsB.size === 0) return 0;
  let intersection = 0;
  for (const gram of gramsA) if (gramsB.has(gram)) intersection += 1;
  return (2 * intersection) / (gramsA.size + gramsB.size);
}

/**
 * Full fuzzy verdict for two folded names: `null` when they are not similar
 * enough to be considered at all, otherwise the accepted similarity level.
 * Levenshtein decides the band; the bigram coefficient is a confirming gate
 * that rejects look-alike strings with different character content.
 */
export function fuzzyVerdict(
  a: string,
  b: string,
): { band: 'fuzzy' | 'spelling_variant'; score: number } | null {
  const lev = levenshteinRatio(a, b);
  if (lev < FUZZY_VARIANT_THRESHOLD) return null;
  const dice = bigramSimilarity(a, b);
  if (dice < 0.5) return null;
  return lev >= FUZZY_CONFIRM_THRESHOLD ? { band: 'fuzzy', score: lev } : { band: 'spelling_variant', score: lev };
}

/**
 * Similarity thresholds. EXACT/ALIAS matching needs no threshold. Fuzzy hits
 * must clear a deliberately strict bar to count as CONFIRMED matches; the
 * slightly softer band below only yields a lower-confidence spelling-variant
 * confirmation. These floors are product guarantees — do not lower them to
 * make the matcher match more.
 */
export const FUZZY_CONFIRM_THRESHOLD = 0.82;
const FUZZY_VARIANT_THRESHOLD = 0.75;
/** Overall confidence an entry needs before the UI may auto-apply it. */
export const CONFIRM_CONFIDENCE = 0.6;
const MIN_TOKEN_LENGTH_FOR_FUZZY = 4;

// ---------------------------------------------------------------------------
// Matching stages
// ---------------------------------------------------------------------------

type DistrictHit = { district: string; bn?: string; exact: boolean; rank: number; score: number; window: [number, number] };

function findDistricts(tokens: string[]): DistrictHit[] {
  const hits: DistrictHit[] = [];
  for (const gram of ngrams(tokens, 3)) {
    const key = foldForMatch(gram.text);
    const exact = districtIndex.find((entry) => entry.key === key);
    if (exact) {
      hits.push({ district: exact.value, bn: exact.bn, exact: true, rank: 2, score: 1, window: [gram.from, gram.to] });
      continue;
    }
    // Fuzzy only for single-token variants ("Dhka", "Rajsahi" style typos) —
    // never across multi-word windows, and never below the strict threshold.
    if (gram.from + 1 === gram.to && key.length >= MIN_TOKEN_LENGTH_FOR_FUZZY) {
      let best: { entry: IndexedName; verdict: { band: 'fuzzy' | 'spelling_variant'; score: number } } | null = null;
      for (const entry of districtIndex) {
        if (Math.abs(entry.key.length - key.length) > 2) continue;
        const verdict = fuzzyVerdict(key, entry.key);
        if (verdict && (!best || verdict.score > best.verdict.score)) best = { entry, verdict };
      }
      if (best && best.verdict.band === 'fuzzy') {
        hits.push({
          district: best.entry.value,
          bn: best.entry.bn,
          exact: false,
          rank: 1,
          score: best.verdict.score,
          window: [gram.from, gram.to],
        });
      }
    }
  }
  return hits;
}

type AreaHit = {
  area: BdArea;
  source: AreaSource;
  rank: number;
  score: number;
  window: [number, number];
};

function findAreas(tokens: string[]): AreaHit[] {
  const hits: AreaHit[] = [];
  for (const gram of ngrams(tokens, 4)) {
    const key = foldForMatch(gram.text);
    const exact = areaIndex.filter((entry) => entry.key === key);
    if (exact.length > 0) {
      for (const entry of exact) {
        hits.push({ area: entry.value, source: 'alias', rank: 2, score: 1, window: [gram.from, gram.to] });
      }
      continue;
    }
    if (gram.from + 1 === gram.to && key.length >= MIN_TOKEN_LENGTH_FOR_FUZZY) {
      // A token that IS a district name is a district clue, not a fuzzy area.
      if (districtNames.has(key)) continue;
      let best: { entry: IndexedArea; verdict: { band: 'fuzzy' | 'spelling_variant'; score: number } } | null = null;
      for (const entry of areaIndex) {
        if (Math.abs(entry.key.length - key.length) > 2) continue;
        const verdict = fuzzyVerdict(key, entry.key);
        if (verdict && (!best || verdict.score > best.verdict.score)) best = { entry, verdict };
      }
      if (best) {
        hits.push({
          area: best.entry.value,
          source: best.verdict.band === 'fuzzy' ? 'fuzzy' : 'spelling_variant',
          rank: best.verdict.band === 'fuzzy' ? 1 : 0,
          score: best.verdict.score,
          window: [gram.from, gram.to],
        });
      }
    } else {
      // Multi-word window with no exact hit — try fuzzy against multi-word
      // names ("bashundhara residental area", "uttara model town" typos).
      // Skip windows that contain a district name: "bogura near …" must not
      // fuzzy-become "Bogura Sadar" — the district word is a clue, not the
      // start of an area name.
      const containsDistrictName = key.split(' ').some((token) => districtNames.has(token));
      if (containsDistrictName) continue;
      let best: { entry: IndexedArea; verdict: { band: 'fuzzy' | 'spelling_variant'; score: number } } | null = null;
      for (const entry of areaIndex) {
        if (!entry.key.includes(' ')) continue;
        if (Math.abs(entry.key.split(' ').length - key.split(' ').length) > 1) continue;
        const verdict = fuzzyVerdict(key, entry.key);
        if (verdict && (!best || verdict.score > best.verdict.score)) best = { entry, verdict };
      }
      if (best) {
        hits.push({
          area: best.entry.value,
          source: best.verdict.band === 'fuzzy' ? 'fuzzy' : 'spelling_variant',
          rank: best.verdict.band === 'fuzzy' ? 1 : 0,
          score: best.verdict.score,
          window: [gram.from, gram.to],
        });
      }
    }
  }
  return hits;
}

/**
 * Greedy longest-match selection: prefer higher rank, longer window, higher
 * score. Overlapping lower-quality hits are suppressed, BUT hits with the same
 * window and a different identity survive — two districts genuinely sharing
 * one locality name ("Khanpur" in Narayanganj and Jashore) must both become
 * candidates, not collapse into whichever sorted first.
 */
function dedupeHits<T extends { rank: number; score: number; window: [number, number] }>(
  hits: T[],
  identity: (hit: T) => string,
): T[] {
  const sorted = hits.slice().sort((left, right) => {
    if (right.rank !== left.rank) return right.rank - left.rank;
    const length = right.window[1] - right.window[0] - (left.window[1] - left.window[0]);
    if (length !== 0) return length;
    if (right.score !== left.score) return right.score - left.score;
    if (left.window[0] !== right.window[0]) return left.window[0] - right.window[0];
    return identity(left).localeCompare(identity(right));
  });
  const chosen: T[] = [];
  for (const hit of sorted) {
    const suppressed = chosen.some((existing) => {
      const overlaps = hit.window[0] < existing.window[1] && existing.window[0] < hit.window[1];
      if (!overlaps) return false;
      const sameWindow = hit.window[0] === existing.window[0] && hit.window[1] === existing.window[1];
      return identity(hit) === identity(existing) || !sameWindow;
    });
    if (!suppressed) chosen.push(hit);
  }
  return chosen.sort((left, right) => left.window[0] - right.window[0]);
}

function confidenceFrom(score: number, source: string): number {
  switch (source) {
    case 'explicit':
    case 'alias':
      return 0.95;
    case 'exact':
      return 0.95;
    case 'fuzzy':
      return Math.max(0.62, Math.min(0.85, score));
    case 'variant':
    case 'spelling_variant':
      return 0.45;
    default:
      return 0.5;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Match a free-text Bangladesh address to a District + Area/Thana pair.
 * Pure and deterministic: same input → same output, always.
 */
export function matchBangladeshAddress(address: string): AddressMatchResult {
  const empty: AddressMatchResult = { status: 'no_match', district: null, area: null, confidence: 0, candidates: [] };
  const normalized = normalizeAddressText(address ?? '');
  if (!normalized) return empty;
  const tokens = normalized.split(' ').filter(Boolean);
  if (tokens.length === 0) return empty;

  const districtHits = dedupeHits(findDistricts(tokens), (hit) => hit.district);
  const areaHitsRaw = findAreas(tokens);

  // Spelling-variant area hits are SUGGESTIONS, never evidence: drop them
  // whenever a confirmed hit exists, and drop them entirely when they would
  // manufacture ambiguity across districts.
  const confirmedAreaHits = areaHitsRaw.filter((hit) => hit.source !== 'spelling_variant');
  let areaHits = dedupeHits(confirmedAreaHits.length > 0 ? confirmedAreaHits : areaHitsRaw, (hit) => `${hit.area.district}/${hit.area.en}`);
  if (confirmedAreaHits.length === 0) {
    const parents = new Set(areaHits.map((hit) => hit.area.district));
    if (parents.size > 1) areaHits = [];
  }

  // -- District resolution --------------------------------------------------
  // Several explicit district names in one address (e.g. "Sherpur, Bogura",
  // where Sherpur is ALSO an upazila of Bogura): the hit whose name is not
  // itself an area name wins; ties go to the LAST occurrence, because
  // Bangladeshi addresses conventionally end with the district.
  const nonColliding = districtHits.filter((hit) => !areaIndex.some((entry) => entry.key === foldForMatch(hit.district) && entry.value.district !== hit.district));
  const chosenDistrict = nonColliding.length > 0 ? nonColliding[nonColliding.length - 1] : districtHits[districtHits.length - 1];
  const explicitDistrict = chosenDistrict;
  let confirmedDistrict: DistrictMatch | null = null;
  let districtConfidence = 0;

  const resolveDistrictFrom = (hit: DistrictHit): { district: DistrictMatch; confidence: number } => ({
    district: { en: hit.district, bn: hit.bn, source: 'explicit' },
    confidence: hit.exact ? 0.95 : Math.max(0.62, Math.min(0.85, hit.score)),
  });

  // -- Area hits constrained by the explicit district clue (Rule B) ---------
  if (explicitDistrict) {
    const resolved = resolveDistrictFrom(explicitDistrict);
    const inDistrict = areaHits.filter((hit) => hit.area.district === explicitDistrict.district);
    const best = inDistrict[0];
    if (best) {
      confirmedDistrict = resolved.district;
      districtConfidence = resolved.confidence;
      const areaConfidence = confidenceFrom(best.score, best.source);
      let confidence =
        round2(Math.min(resolved.confidence, areaConfidence) * 0.5 + Math.max(resolved.confidence, areaConfidence) * 0.5);
      // A spelling-variant area is only a suggestion even when anchored by an
      // explicit district: cap it below the auto-accept confidence so the
      // dialogue never silently applies an unconfirmed spelling.
      if (best.source === 'spelling_variant') confidence = Math.min(confidence, 0.55);
      return {
        status: 'matched',
        district: confirmedDistrict,
        area: {
          en: best.area.en,
          bn: best.area.bn,
          type: best.area.type,
          source: best.source,
        },
        confidence,
        candidates: [],
      };
    }
    // District clue present, no matching area → district-only is a valid result.
    return {
      status: 'district_only',
      district: resolved.district,
      area: null,
      confidence: round2(resolved.confidence),
      candidates: [],
    };
  }

  // -- District inference from area (Rule A) --------------------------------
  if (areaHits.length > 0) {
    const parents = new Set(areaHits.map((hit) => hit.area.district));
    if (parents.size === 1) {
      const best = areaHits[0];
      const districtEntry = DISTRICTS.find((entry) => entry.en === best.area.district);
      const areaConfidence = confidenceFrom(best.score, best.source);
      const districtConfidenceInferred = 0.9;
      let confidence =
        round2(Math.min(areaConfidence, districtConfidenceInferred) * 0.5 + Math.max(areaConfidence, districtConfidenceInferred) * 0.5);
      if (best.source === 'spelling_variant') confidence = Math.min(confidence, 0.55);
      return {
        status: 'matched',
        district: {
          en: best.area.district,
          bn: districtEntry?.bn,
          source: 'inferred_from_area',
        },
        area: { en: best.area.en, bn: best.area.bn, type: best.area.type, source: best.source },
        confidence,
        candidates: [],
      };
    }
    // Rule C: several plausible (district, area) pairs → report ALL complete
    // pairs; resolve nothing.
    const candidates: AddressCandidatePair[] = areaHits
      .slice()
      .sort((left, right) => left.area.district.localeCompare(right.area.district) || left.area.en.localeCompare(right.area.en))
      .map((hit) => {
        const districtEntry = DISTRICTS.find((entry) => entry.en === hit.area.district);
        return {
          district: { en: hit.area.district, bn: districtEntry?.bn },
          area: { en: hit.area.en, bn: hit.area.bn, type: hit.area.type },
        };
      });
    return {
      status: 'ambiguous',
      district: null,
      area: null,
      confidence: 0,
      candidates,
    };
  }

  // -- District-only / fuzzy district --------------------------------------
  if (districtHits.length > 0) {
    const best = districtHits[0];
    const resolved = resolveDistrictFrom(best);
    confirmedDistrict = resolved.district;
    districtConfidence = resolved.confidence;
    return {
      status: 'district_only',
      district: confirmedDistrict,
      area: null,
      confidence: round2(districtConfidence),
      candidates: [],
    };
  }
  return empty;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
