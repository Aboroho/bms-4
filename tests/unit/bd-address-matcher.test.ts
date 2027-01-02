import { describe, expect, it } from 'vitest';
import { matchBangladeshAddress, normalizeAddressText, FUZZY_CONFIRM_THRESHOLD } from '@/lib/geo/bd-address-matcher';
import { ALL_LOCATIONS, CURATED_AREAS, OFFICIAL_LOCATIONS } from '@/lib/geo/bd-areas';
import { DISTRICTS, searchAliasesForDistrict } from '@/lib/geo/bd-locations';

describe('normalizeAddressText', () => {
  it('converts Bengali digits to English digits', () => {
    expect(normalizeAddressText('মিরপুর ১০, ঢাকা')).toBe('মিরপুর 10 ঢাকা');
  });

  it('strips punctuation and collapses whitespace (case preserved)', () => {
    expect(normalizeAddressText('House 12, Road-5; Block-C...  Dhanmondi')).toBe('House 12 Road 5 Block C Dhanmondi');
  });
});

describe('dataset integrity', () => {
  it('has stable unique IDs and required fields on every location', () => {
    const ids = new Set<string>();
    for (const area of ALL_LOCATIONS) {
      expect(ids.has(area.id), `duplicate id ${area.id}`).toBe(false);
      ids.add(area.id);
      expect(area.en.trim().length).toBeGreaterThan(0);
      expect(area.district.trim().length).toBeGreaterThan(0);
      expect(area.type).toBeDefined();
      expect(area.source.length).toBeGreaterThan(0);
    }
  });

  it('derives official locations from bd-locations.json without loss', () => {
    const rows = DISTRICTS.reduce((sum, district) => sum + district.upazilas.length, 0);
    const distinct = new Set(DISTRICTS.flatMap((district) => district.upazilas.map((upazila) => `${district.en}|${upazila.en}`))).size;
    expect(rows).toBe(494);
    // The source JSON repeats two Natore rows; derivation dedupes them.
    expect(distinct).toBe(492);
    expect(OFFICIAL_LOCATIONS).toHaveLength(distinct);
  });

  it('every curated area names a district that exists in bd-locations.json', () => {
    const names = new Set(DISTRICTS.map((district) => district.en));
    for (const area of CURATED_AREAS) {
      expect(names.has(area.district), `${area.en} → unknown district ${area.district}`).toBe(true);
    }
  });

  it('no area name shadows a district name (matcher guard dataset check)', () => {
    const districtKeys = new Set<string>();
    for (const district of DISTRICTS) {
      districtKeys.add(district.en.toLowerCase());
      for (const alias of searchAliasesForDistrict(district.en)) districtKeys.add(alias.toLowerCase());
    }
    for (const area of CURATED_AREAS) {
      for (const name of [area.en, ...(area.aliases ?? [])]) {
        expect(districtKeys.has(name.toLowerCase()), `${area.en} shadows district name "${name}"`).toBe(false);
      }
    }
  });

  it('curated Dhaka coverage from the spec is present', () => {
    const dhaka = new Set(CURATED_AREAS.filter((area) => area.district === 'Dhaka').map((area) => area.en));
    for (const required of [
      'Uttara',
      'Mirpur',
      'Mohammadpur',
      'Gulshan',
      'Gulshan 1',
      'Gulshan 2',
      'Dhanmondi',
      'Banani',
      'Bashundhara Residential Area',
      'Nikunja',
      'Khilgaon',
      'Rampura',
      'Malibagh',
      'Motijheel',
      'Paltan',
      'Tejgaon',
      'Farmgate',
      'Jatrabari',
      'Shyamoli',
      'Adabor',
      'Pallabi',
      'Kafrul',
      'Wari',
      'Lalbagh',
      'Old Dhaka',
    ]) {
      expect(dhaka.has(required), `missing curated Dhaka area ${required}`).toBe(true);
    }
    expect(dhaka.has('Uttara Sector 4')).toBe(true);
    expect(dhaka.has('Mirpur 10')).toBe(true);
  });
});

describe('matchBangladeshAddress — exact matching', () => {
  it('matches English metro area + district', () => {
    const result = matchBangladeshAddress('House 12, Road 5, Dhanmondi, Dhaka');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Dhaka');
    expect(result.district?.source).toBe('explicit');
    expect(result.area?.en).toBe('Dhanmondi');
    expect(result.confidence).toBeGreaterThan(0.9);
  });

  it('matches Bengali text with Bengali digits', () => {
    const result = matchBangladeshAddress('মিরপুর ১০, ঢাকা');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Dhaka');
    expect(result.area?.en).toBe('Mirpur 10');
  });

  it('matches mixed Bengali/English input', () => {
    const result = matchBangladeshAddress('Block D, Bashundhara R/A, Dhaka');
    expect(result.status).toBe('matched');
    expect(result.area?.en).toBe('Bashundhara Residential Area');
    expect(result.district?.en).toBe('Dhaka');
  });

  it('matches numbered sectors (Uttara Sector 4, Dhaka)', () => {
    const result = matchBangladeshAddress('Uttara Sector 4 Dhaka 1230');
    expect(result.status).toBe('matched');
    expect(result.area?.en).toBe('Uttara Sector 4');
    expect(result.district?.en).toBe('Dhaka');
  });

  it('matches official upazilas too', () => {
    const result = matchBangladeshAddress('Savar, Dhaka');
    expect(result.status).toBe('matched');
    expect(result.area?.en).toBe('Savar');
    expect(result.district?.en).toBe('Dhaka');
  });

  it('prefers the longest area match over its prefix', () => {
    const result = matchBangladeshAddress('Mirpur 10, Dhaka');
    expect(result.area?.en).toBe('Mirpur 10');
  });
});

describe('matchBangladeshAddress — district inference', () => {
  it('infers the district from a uniquely-parented area (Rule A)', () => {
    const result = matchBangladeshAddress('2 no gate, Uttara');
    expect(result.status).toBe('matched');
    expect(result.area?.en).toBe('Uttara');
    expect(result.district?.en).toBe('Dhaka');
    expect(result.district?.source).toBe('inferred_from_area');
  });

  it('infers Chattogram from Agrabad', () => {
    const result = matchBangladeshAddress('Agrabad Commercial Area');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Chattogram');
    expect(result.area?.en).toBe('Agrabad');
  });

  it('infers the district for Bengali-only area input', () => {
    const result = matchBangladeshAddress('আগ্রাবাদ');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Chattogram');
    expect(result.area?.en).toBe('Agrabad');
  });
});

describe('matchBangladeshAddress — ambiguity and hierarchy', () => {
  it('reports complete candidate pairs for an area shared by districts (Rule C)', () => {
    const result = matchBangladeshAddress('Khanpur, near the bazar');
    expect(result.status).toBe('ambiguous');
    expect(result.district).toBeNull();
    expect(result.area).toBeNull();
    expect(result.candidates.length).toBeGreaterThanOrEqual(2);
    for (const pair of result.candidates) {
      expect(pair.district.en).toBeDefined();
      expect(pair.area?.en).toBe('Khanpur');
    }
  });

  it('uses an explicit district clue to disambiguate a shared area (Rule B)', () => {
    const result = matchBangladeshAddress('Khanpur, Narayanganj');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Narayanganj');
    expect(result.area?.en).toBe('Khanpur');
  });

  it('dropping an area whose parent contradicts the explicit district', () => {
    const result = matchBangladeshAddress('Uttara, Khulna');
    expect(result.status).toBe('district_only');
    expect(result.district?.en).toBe('Khulna');
    expect(result.area).toBeNull();
  });

  it('never forces a famous locality into a district that was not found', () => {
    const result = matchBangladeshAddress('Gulshan 2');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Dhaka');
    expect(result.area?.en).toBe('Gulshan 2');
  });
});

describe('matchBangladeshAddress — partial results and false positives', () => {
  it('returns district_only when only the district is recognizable', () => {
    const result = matchBangladeshAddress('Some street in Bogura near the bridge');
    expect(result.status).toBe('district_only');
    expect(result.district?.en).toBe('Bogura');
    expect(result.area).toBeNull();
  });

  it('returns no_match for unrelated text without inventing values', () => {
    const result = matchBangladeshAddress('lorem ipsum dolor sit amet');
    expect(result.status).toBe('no_match');
    expect(result.district).toBeNull();
    expect(result.area).toBeNull();
    expect(result.candidates).toHaveLength(0);
  });

  it('returns no_match for gibberish short tokens (no fuzzy overreach)', () => {
    const result = matchBangladeshAddress('xyz ab qw');
    expect(result.status).toBe('no_match');
  });

  it('keeps district-alias handling (Chittagong → Chattogram)', () => {
    const result = matchBangladeshAddress('Nasirabad, Chittagong');
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Chattogram');
    expect(result.area?.en).toBe('Nasirabad');
  });

  it('does not treat an unrelated number or note as a location', () => {
    const result = matchBangladeshAddress('order 98231 deliver after 6pm ring the bell twice');
    expect(result.status).toBe('no_match');
  });
});

describe('matchBangladeshAddress — spelling variants and determinism', () => {
  it('recovers a mild spelling variant via fuzzy matching (strict threshold)', () => {
    const result = matchBangladeshAddress('Dhanmondy, Dhaka');
    expect(result.status).toBe('matched');
    expect(result.area?.en).toBe('Dhanmondi');
    expect(result.area?.source).toBe('fuzzy');
    expect(FUZZY_CONFIRM_THRESHOLD).toBeGreaterThanOrEqual(0.82);
  });

  it('recovers district spelling variants', () => {
    const result = matchBangladeshAddress('Rajshahi, Boalia area'.replace('Rajshahi', 'Rajsahi'));
    expect(result.status).toBe('matched');
    expect(result.district?.en).toBe('Rajshahi');
    expect(result.area?.en).toBe('Boalia');
  });

  it('is deterministic — same input, same output, repeated', () => {
    const input = 'Apt 3B, Nikunja 2, Khilkhet, Dhaka';
    const first = matchBangladeshAddress(input);
    const second = matchBangladeshAddress(input);
    expect(second).toEqual(first);
  });

  it('handles empty and whitespace-only input', () => {
    expect(matchBangladeshAddress('').status).toBe('no_match');
    expect(matchBangladeshAddress('   ').status).toBe('no_match');
  });

  it('never returns an area without a district (invariant)', () => {
    const inputs = [
      'Mirpur 10',
      'উত্তরা সেক্টর ৫',
      'Khanpur',
      'Gulshan',
      'Bashundhara R/A',
      'Agrabad',
      '1234 random street',
      'Old Dhaka near Lalbagh fort',
    ];
    for (const input of inputs) {
      const result = matchBangladeshAddress(input);
      if (result.area) {
        expect(result.district, `area without district for "${input}"`).not.toBeNull();
      }
      if (result.status === 'ambiguous') {
        expect(result.candidates.length).toBeGreaterThan(0);
        for (const pair of result.candidates) expect(pair.area).not.toBeNull();
      }
    }
  });
});
