import { defineConfig } from 'vitest/config';

// Unit tests for the game's pure logic (progress, viral links, records…).
// The two legacy files src/utils/tracks.test.ts and
// src/utils/vehiclePhysics.test.ts were script-style assertion dumps
// (top-level asserts + console.log) written before any runner existed;
// they were migrated to real Vitest suites on 2026-12-30 with their
// assertions unchanged, so no exclusions are needed any more.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**']
  }
});
