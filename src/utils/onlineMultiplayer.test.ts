import { describe, expect, it } from 'vitest';
import { getRegionByCode, REGIONS } from './onlineMultiplayer';

// Only the pure region catalogue of the online client is pinned here: the
// WebSocket transport itself is covered by the onlineUi state tests and by
// played sessions. Importing this module is safe in tests because the client
// singleton never dials until ensureConnected() is called.

describe('REGIONS catalogue', () => {
  it('has unique codes and complete display data', () => {
    const codes = REGIONS.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const region of REGIONS) {
      expect(region.code.length).toBeGreaterThan(0);
      expect(region.name.length).toBeGreaterThan(0);
      expect(region.flag.length).toBeGreaterThan(0);
    }
  });

  it('leads with Madrid as the default region', () => {
    expect(REGIONS[0].code).toBe('ES-MD');
  });
});

describe('getRegionByCode', () => {
  it('returns the exact region for a known code', () => {
    const region = getRegionByCode('LATAM');
    expect(region.code).toBe('LATAM');
    expect(region.name).toBe('Latinoamérica');
  });

  it('falls back to the default region for unknown or empty codes', () => {
    expect(getRegionByCode('XX-YY')).toBe(REGIONS[0]);
    expect(getRegionByCode('')).toBe(REGIONS[0]);
  });
});
