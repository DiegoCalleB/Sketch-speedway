import { defineConfig } from 'vitest/config';

// Unit tests for the game's pure logic (progress, viral links, records…).
// The two legacy files src/utils/tracks.test.ts and
// src/utils/vehiclePhysics.test.ts are NOT Vitest suites: they are
// script-style assertion dumps (top-level asserts + console.log) written
// before any runner existed. They are excluded here so `npm test` stays a
// real suite; migrating them is a separate job.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      'src/utils/tracks.test.ts',
      'src/utils/vehiclePhysics.test.ts'
    ]
  }
});
