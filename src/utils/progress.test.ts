// Unit tests for the local progression/persistence layer (progress.ts):
// stars, track unlocks, last-track memory and the saved race setup used by
// the menu wizard. Run with: npx tsx src/utils/progress.test.ts
import {
  loadSetup,
  saveSetup,
  computeStars,
  isTrackUnlocked,
  starIcons,
  totalStars,
  loadLastTrackId,
  saveLastTrackId,
  SETUP_KEY
} from './progress';

// Minimal localStorage stub (progress.ts only touches it inside functions).
const store = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear()
};

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`TEST FAILED: ${message}`);
  }
  console.log(`✓ ${message}`);
}

console.log('--- RUNNING PROGRESS / PERSISTENCE TEST SUITE ---');

// --- Saved setup: empty storage yields no overrides -------------------------
store.clear();
const empty = loadSetup();
assert(
  empty.gameMode === undefined && empty.totalLaps === undefined && empty.numPlayers === undefined,
  'loadSetup with empty storage returns no overrides'
);

// --- Saved setup: full round-trip -------------------------------------------
saveSetup({
  gameMode: 'multiplayer',
  totalLaps: 5,
  lightingPreset: 'night',
  weather: 'rain',
  numPlayers: 4,
  aiArchetype: 'aggressive'
});
const loaded = loadSetup();
assert(loaded.gameMode === 'multiplayer', 'loadSetup round-trips gameMode');
assert(loaded.totalLaps === 5, 'loadSetup round-trips totalLaps');
assert(loaded.lightingPreset === 'night', 'loadSetup round-trips lightingPreset');
assert(loaded.weather === 'rain', 'loadSetup round-trips weather');
assert(loaded.numPlayers === 4, 'loadSetup round-trips numPlayers');
assert(loaded.aiArchetype === 'aggressive', 'loadSetup round-trips aiArchetype');

// --- Saved setup: invalid values are dropped, never crash the boot ----------
store.set(
  SETUP_KEY,
  JSON.stringify({
    gameMode: 'online', // not a local mode
    totalLaps: 99, // out of range
    lightingPreset: 'dawn', // unknown preset
    weather: 'snow', // unknown weather
    numPlayers: 9, // out of range
    aiArchetype: 'kamikaze' // unknown archetype
  })
);
const sanitized = loadSetup();
assert(
  Object.keys(sanitized).length === 0,
  'loadSetup drops every invalid field instead of trusting the blob'
);

store.set(SETUP_KEY, '{not json');
assert(Object.keys(loadSetup()).length === 0, 'loadSetup survives corrupt JSON');

// --- Stars: calibration against the perfect lap ------------------------------
assert(computeStars(60_000, 50_000) === 3, 'lap at 120% of perfect earns 3 stars');
assert(computeStars(64_000, 50_000) === 3, 'lap at exactly 128% of perfect earns 3 stars');
assert(computeStars(80_000, 50_000) === 2, 'lap at exactly 160% of perfect earns 2 stars');
assert(computeStars(90_000, 50_000) === 1, 'slow finished lap earns 1 star');
assert(computeStars(60_000, null) === 1, 'no perfect-lap reference still earns 1 star for finishing');
assert(computeStars(0, 50_000) === 0, 'invalid lap time earns 0 stars');
assert(computeStars(60_000, 50_000, 40) === 1, 'wrecked chassis (<45 health) caps at 1 star');
assert(computeStars(60_000, 50_000, 60) === 2, 'damaged chassis (<70 health) caps at 2 stars');
assert(computeStars(60_000, 50_000, 95) === 3, 'healthy chassis keeps 3 stars');

// --- Unlocks: stars are medals, never locks ----------------------------------
assert(isTrackUnlocked('monaco', {}) === true, 'Mónaco is playable with zero stars');
assert(isTrackUnlocked('jarama', {}) === true, 'Jarama is playable with zero stars');
assert(isTrackUnlocked('oval', {}) === true, 'Óvalo is playable with zero stars');

// --- Star icons / totals -------------------------------------------------------
assert(starIcons(0) === '☆☆☆', 'starIcons(0) renders three empty stars');
assert(starIcons(2) === '★★☆', 'starIcons(2) renders two filled stars');
assert(starIcons(9) === '★★★', 'starIcons clamps above 3');
assert(totalStars({ oval: 3, monaco: 2, jarama: 0 }) === 5, 'totalStars sums per-track stars');

// --- Last track memory ---------------------------------------------------------
store.clear();
assert(loadLastTrackId() === null, 'no last track on first run (Óvalo tutorial default)');
saveLastTrackId('monaco');
assert(loadLastTrackId() === 'monaco', 'last track round-trips');

console.log('--- ALL PROGRESS TESTS PASSED ---');
