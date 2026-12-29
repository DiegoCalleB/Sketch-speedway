import { PUBLIC_WEB_URL } from './viral';
import type { WeatherCondition } from '../types';

// ---------------------------------------------------------------------------
// Pure helpers for the guided online flow (Option B, §39 of the audit):
//  - Room invite links (#sala=XXXX), reusing the same hash-link idea as the
//    ghost-challenge links (#r=...) but kept deliberately simple: the room
//    code is short and human-dictable, so it travels in plain text.
//  - Honest connection state: "CONECTANDO..." is only honest for a few
//    seconds; after that the UI must say "sin conexión" and offer a retry.
//  - Classification of the server's room errors so each error can offer its
//    way out (create my room / see public rooms).
//  - Lobby / drawing status lines that explain what happens next.
// Everything here is pure and unit-tested (onlineUi.test.ts).
// ---------------------------------------------------------------------------

export const ROOM_CODE_LENGTH = 4;
export const MAX_ROOM_PLAYERS = 4;
/** How long "connecting" is a fair description before we call it offline. */
export const CONNECTION_GRACE_MS = 4000;

export function normalizeRoomCode(raw: string): string {
  return (raw || '').toUpperCase().replace(/\s+/g, '');
}

/**
 * A room code is exactly 4 characters from the server's own alphabet
 * (server.ts generateRoomCode: letters and digits 2-9, without I/O/0/1).
 * Validating against anything narrower would reject real rooms.
 */
export function isValidRoomCode(code: string): boolean {
  return /^[A-HJ-NP-Z2-9]{4}$/.test(code);
}

// --- Room invite links --------------------------------------------------------

export function buildRoomInviteUrl(code: string): string | null {
  const clean = normalizeRoomCode(code);
  if (!isValidRoomCode(clean)) return null;
  return `${PUBLIC_WEB_URL}#sala=${clean}`;
}

export function parseRoomInviteFromHash(hash: string): string | null {
  try {
    if (!hash || !hash.startsWith('#sala=')) return null;
    // Strict: the hash segment must be a valid code as-is (after case/space
    // normalization). No silent character stripping: a mangled link must
    // fail, never mutate into a different room's code.
    const clean = normalizeRoomCode(decodeURIComponent(hash.slice('#sala='.length)));
    return isValidRoomCode(clean) ? clean : null;
  } catch {
    return null;
  }
}

/** Share text for the invite: link first (one tap), manual route as fallback. */
export function buildRoomInviteShareText(code: string): string {
  const clean = normalizeRoomCode(code);
  const url = buildRoomInviteUrl(clean);
  const linkPart = url ? ` Entra directo con este enlace: ${url}` : '';
  return (
    `¡Te reto en Draw Race! 🏁${linkPart} ` +
    `Si el enlace no te lleva, abre el juego, toca «Jugar online» → «Unirme con un código» y escribe ${clean}.`
  );
}

// --- Honest connection state ----------------------------------------------------

export type ConnectionUiState = 'online' | 'connecting' | 'offline';

export function connectionUiState(
  connected: boolean,
  msSinceAttempt: number,
  graceMs: number = CONNECTION_GRACE_MS
): ConnectionUiState {
  if (connected) return 'online';
  return msSinceAttempt >= graceMs ? 'offline' : 'connecting';
}

export const OFFLINE_BAND_TEXT =
  'Sin conexión con el servidor de salas. Comprueba tu internet y toca «Reintentar».';

// --- Room error classification (server texts live in server.ts, read-only) ------

export type RoomErrorKind = 'not_found' | 'full' | 'other';

export function classifyRoomError(message: string | null | undefined): RoomErrorKind {
  if (!message) return 'other';
  if (message.includes('no existe')) return 'not_found';
  if (message.includes('está llena') || message.includes('esta llena')) return 'full';
  return 'other';
}

// --- Status lines that explain what happens next ---------------------------------

export function weatherLabelEs(weather: WeatherCondition): string {
  return weather === 'rain' ? 'Lluvia' : 'Seco';
}

/** Host-facing lobby line (P2): how many you are and that starting is fine. */
export function lobbyStatusLine(playerCount: number): string {
  const n = Math.max(0, Math.min(MAX_ROOM_PLAYERS, playerCount));
  if (n >= MAX_ROOM_PLAYERS) {
    return `Sala completa: sois ${MAX_ROOM_PLAYERS} de ${MAX_ROOM_PLAYERS} pilotos. ¡A dibujar!`;
  }
  if (n === 1) {
    return `Estás tú solo en la sala (1 de ${MAX_ROOM_PLAYERS}). Puedes empezar ya: los huecos los rellena la IA.`;
  }
  return `Sois ${n} de ${MAX_ROOM_PLAYERS}. Puedes empezar ya: los huecos los rellena la IA.`;
}

/** Guest-facing lobby line: who you wait for and what you will do next. */
export function guestWaitingLine(hostName: string): string {
  const name = (hostName || '').trim() || 'el anfitrión';
  return `Esperando a que ${name} le dé a empezar. En cuanto arranque, te tocará dibujar tu trazada: ve pensando tu línea.`;
}

export const HOST_START_MICROTEXT =
  'Al pulsar, cada piloto dibuja su trazada en su móvil. La carrera empieza sola cuando todos la tengan.';

/** Drawing-phase band line (P3): the race starts by itself when all are ready. */
export function drawingProgressText(submitted: number, total: number): string {
  const done = Math.max(0, Math.min(submitted, total));
  return `La carrera empieza en cuanto todos estén listos (${done} de ${total})`;
}
