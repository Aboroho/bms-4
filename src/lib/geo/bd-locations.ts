import data from './bd-locations.json';
import { can } from '@/lib/auth/authorize';

/**
 * Bangladesh administrative reference data: 8 divisions, 64 districts and 494
 * upazilas/thanas, with English and Bengali names.
 *
 * Kept as a committed JSON file rather than a runtime dependency so address
 * entry keeps working with no network hop, and so a district's upazilas are a
 * synchronous lookup instead of a round trip.
 */

export type Upazila = { en: string; bn: string };
export type District = { en: string; bn: string; division: string; upazilas: Upazila[] };

export const DISTRICTS: District[] = data.districts as District[];
export const DIVISIONS: string[] = data.divisions;

const byName = new Map(DISTRICTS.map((district) => [district.en.toLowerCase(), district]));

/** Spellings that changed in 2018 or are commonly typed either way. */
const DISTRICT_ALIASES: Record<string, string> = {
  // (alias spelling -> canonical English district name)
  barisal: 'Barishal',
  chittagong: 'Chattogram',
  comilla: 'Cumilla',
  jessore: 'Jashore',
  bogra: 'Bogura',
  chapainawabganj: 'Chapai Nawabganj',
  'chapai nababganj': 'Chapai Nawabganj',
  coxsbazar: "Cox's Bazar",
  "cox's bazar": "Cox's Bazar",
  'cox bazar': "Cox's Bazar",
  jhalokati: 'Jhalokathi',
  jhalakathi: 'Jhalokathi',
  khagrachari: 'Khagrachhari',
  lakshmipur: 'Laxmipur',
  moulvibazar: 'Moulvibazar',
  maulvibazar: 'Moulvibazar',
  netrokona: 'Netrakona',
  joypurhat: 'Jaipurhat',
};

const aliasesByDistrict = new Map<string, string[]>(
  DISTRICTS.map((district) => [
    district.en.toLowerCase(),
    Object.entries(DISTRICT_ALIASES)
      .filter(([, canonical]) => canonical.toLowerCase() === district.en.toLowerCase())
      .map(([alias]) => alias),
  ]),
);

/**
 * Alternate English spellings that should also FIND this district in search
 * (e.g. "chittagong" finds Chattogram). District-side spellings only — a
 * division name is never an alias, so searching a division cannot match
 * every district in it.
 */
export function searchAliasesForDistrict(districtName: string): string[] {
  return aliasesByDistrict.get(districtName.trim().toLowerCase()) ?? [];
}

/** Resolve a district by its English name, accepting old and alternate spellings. */
export function findDistrict(name: string | null | undefined): District | undefined {
  if (!name) return undefined;
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  const direct = byName.get(key);
  if (direct) return direct;
  const alias = DISTRICT_ALIASES[key];
  return alias ? byName.get(alias.toLowerCase()) : undefined;
}

/**
 * Upazilas for a district, in the source's administrative order.
 * Returns an empty array for a district we do not know (an old free-typed value),
 * so the form can still show it as a plain option and let the user correct it.
 */
export function upazilasOf(districtName: string | null | undefined): Upazila[] {
  return findDistrict(districtName)?.upazilas ?? [];
}

export function isKnownDistrict(name: string | null | undefined): boolean {
  return Boolean(findDistrict(name));
}

export function isUpazilaOf(districtName: string | null | undefined, upazila: string | null | undefined): boolean {
  if (!upazila) return false;
  const key = upazila.trim().toLowerCase();
  return upazilasOf(districtName).some((entry) => entry.en.toLowerCase() === key);
}

/** The district display name for an arbitrary stored value (title-cases unknown ones). */
export function canonicalDistrict(name: string | null | undefined): string {
  if (!name) return '';
  const found = findDistrict(name);
  if (found) return found.en;
  return name
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
