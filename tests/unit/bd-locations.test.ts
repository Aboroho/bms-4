import { describe, expect, it } from 'vitest';
import {
  DISTRICTS,
  DIVISIONS,
  canonicalDistrict,
  findDistrict,
  isKnownDistrict,
  isUpazilaOf,
  upazilasOf,
} from '@/lib/geo/bd-locations';

describe('Bangladesh location reference data', () => {
  it('covers all 64 districts, 8 divisions and every upazila', () => {
    expect(DISTRICTS).toHaveLength(64);
    expect(DIVISIONS).toHaveLength(8);
    const upazilaCount = DISTRICTS.reduce((sum, district) => sum + district.upazilas.length, 0);
    expect(upazilaCount).toBeGreaterThanOrEqual(490);
  });

  it('gives every district a division, a Bengali name and at least one upazila', () => {
    for (const district of DISTRICTS) {
      expect(district.division, district.en).toBeTruthy();
      expect(DIVISIONS).toContain(district.division);
      expect(district.bn, district.en).toBeTruthy();
      expect(district.upazilas.length, district.en).toBeGreaterThan(0);
    }
  });

  it('resolves the spellings the 2018 renaming changed', () => {
    expect(findDistrict('Bogura')?.en).toBe('Bogura');
    expect(findDistrict('Bogra')?.en).toBe('Bogura');
    expect(findDistrict('chittagong')?.en).toBe('Chattogram');
    expect(findDistrict('Comilla')?.en).toBe('Cumilla');
    expect(findDistrict('Jessore')?.en).toBe('Jashore');
    expect(findDistrict('Barisal')?.en).toBe('Barishal');
  });

  it('is case- and whitespace-insensitive', () => {
    expect(findDistrict('  dhaka ')?.en).toBe('Dhaka');
    expect(findDistrict('SYLHET')?.en).toBe('Sylhet');
  });

  it('returns nothing for unknown places instead of throwing', () => {
    expect(findDistrict('Atlantis')).toBeUndefined();
    expect(findDistrict('')).toBeUndefined();
    expect(findDistrict(null)).toBeUndefined();
    expect(upazilasOf('Atlantis')).toEqual([]);
    expect(isKnownDistrict('Atlantis')).toBe(false);
  });

  it('lists the upazilas of a district — Bogura has its twelve', () => {
    const names = upazilasOf('Bogura').map((entry) => entry.en);
    expect(names).toContain('Bogura Sadar');
    expect(names).toContain('Sherpur');
    expect(names).toHaveLength(12);
  });

  it('answers whether an upazila belongs to a district', () => {
    expect(isUpazilaOf('Bogura', 'Sherpur')).toBe(true);
    expect(isUpazilaOf('Bogura', 'sherpur')).toBe(true);
    // Sherpur is also its own district; a Bogura thana is not valid under it.
    expect(isUpazilaOf('Sherpur', 'Sonatala')).toBe(false);
    expect(isUpazilaOf('Bogura', '')).toBe(false);
  });

  it('canonicalises stored spellings for display', () => {
    expect(canonicalDistrict('bogra')).toBe('Bogura');
    expect(canonicalDistrict('dhaka')).toBe('Dhaka');
    expect(canonicalDistrict('')).toBe('');
    // Unknown values keep their words, title-cased, rather than being blanked.
    expect(canonicalDistrict('old town')).toBe('Old Town');
  });

  it('has no duplicate district names', () => {
    const names = DISTRICTS.map((district) => district.en.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });
});
