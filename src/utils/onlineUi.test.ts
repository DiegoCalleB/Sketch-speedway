import { describe, expect, it } from 'vitest';
import {
  buildRoomInviteShareText,
  buildRoomInviteUrl,
  classifyRoomError,
  connectionUiState,
  drawingProgressText,
  guestWaitingLine,
  isValidRoomCode,
  lobbyStatusLine,
  normalizeRoomCode,
  parseRoomInviteFromHash,
  weatherLabelEs,
  CONNECTION_GRACE_MS
} from './onlineUi';
import { PUBLIC_WEB_URL } from './viral';

describe('room codes', () => {
  it('normalizes case and whitespace only', () => {
    expect(normalizeRoomCode(' ab cd ')).toBe('ABCD');
    expect(normalizeRoomCode('ab1d')).toBe('AB1D');
    expect(normalizeRoomCode('')).toBe('');
  });

  it('accepts exactly 4 characters from the server alphabet (letters + digits 2-9)', () => {
    expect(isValidRoomCode('ABCD')).toBe(true);
    expect(isValidRoomCode('K7RT')).toBe(true);
    expect(isValidRoomCode('ZZ99')).toBe(true);
    expect(isValidRoomCode('ABC')).toBe(false);
    expect(isValidRoomCode('ABCDE')).toBe(false);
    expect(isValidRoomCode('abcd')).toBe(false);
  });

  it('rejects characters the server never generates (I, O, 0, 1)', () => {
    expect(isValidRoomCode('ABID')).toBe(false);
    expect(isValidRoomCode('ABOD')).toBe(false);
    expect(isValidRoomCode('AB0D')).toBe(false);
    expect(isValidRoomCode('AB1D')).toBe(false);
  });
});

describe('room invite links (#sala=)', () => {
  it('builds the public URL with the hash code', () => {
    expect(buildRoomInviteUrl('wxyz')).toBe(`${PUBLIC_WEB_URL}#sala=WXYZ`);
  });

  it('refuses to build a link from an invalid code', () => {
    expect(buildRoomInviteUrl('AB')).toBeNull();
    expect(buildRoomInviteUrl('')).toBeNull();
  });

  it('round-trips: parse(build) returns the code', () => {
    const url = buildRoomInviteUrl('KQRT')!;
    const hash = url.slice(url.indexOf('#'));
    expect(parseRoomInviteFromHash(hash)).toBe('KQRT');
  });

  it('round-trips codes with digits, like the server generates', () => {
    expect(parseRoomInviteFromHash('#sala=K7RT')).toBe('K7RT');
    expect(buildRoomInviteUrl('k7rt')).toBe(`${PUBLIC_WEB_URL}#sala=K7RT`);
    // A mangled link must fail, never mutate into another room code.
    expect(parseRoomInviteFromHash('#sala=K7RT9')).toBeNull();
    expect(parseRoomInviteFromHash('#sala=K1RT')).toBeNull();
  });

  it('parses lowercase and whitespace-padded hashes', () => {
    expect(parseRoomInviteFromHash('#sala=kqrt')).toBe('KQRT');
  });

  it('rejects other hashes and malformed codes', () => {
    expect(parseRoomInviteFromHash('#r=abc')).toBeNull();
    expect(parseRoomInviteFromHash('#sala=TOOLONG')).toBeNull();
    expect(parseRoomInviteFromHash('#sala=AB')).toBeNull();
    expect(parseRoomInviteFromHash('')).toBeNull();
    expect(parseRoomInviteFromHash('#sala=')).toBeNull();
  });

  it('share text carries the link and the manual fallback route', () => {
    const text = buildRoomInviteShareText('KQRT');
    expect(text).toContain(`${PUBLIC_WEB_URL}#sala=KQRT`);
    expect(text).toContain('KQRT');
    expect(text).toContain('Unirme con un código');
  });
});

describe('honest connection state', () => {
  it('is online whenever the socket is connected', () => {
    expect(connectionUiState(true, 0)).toBe('online');
    expect(connectionUiState(true, 999999)).toBe('online');
  });

  it('is connecting only inside the grace window', () => {
    expect(connectionUiState(false, 0)).toBe('connecting');
    expect(connectionUiState(false, CONNECTION_GRACE_MS - 1)).toBe('connecting');
  });

  it('turns offline after the grace window — no eternal CONECTANDO', () => {
    expect(connectionUiState(false, CONNECTION_GRACE_MS)).toBe('offline');
    expect(connectionUiState(false, 60000)).toBe('offline');
  });
});

describe('room error classification', () => {
  it('classifies the real server messages', () => {
    expect(classifyRoomError('La sala "KQRT" no existe o ya se ha cerrado.')).toBe('not_found');
    expect(classifyRoomError('La sala "KQRT" está llena (máximo 4 pilotos).')).toBe('full');
  });

  it('falls back to other for unknown or empty messages', () => {
    expect(classifyRoomError('Algo raro pasó')).toBe('other');
    expect(classifyRoomError('')).toBe('other');
    expect(classifyRoomError(null)).toBe('other');
    expect(classifyRoomError(undefined)).toBe('other');
  });
});

describe('status lines', () => {
  it('weather labels in Spanish', () => {
    expect(weatherLabelEs('dry')).toBe('Seco');
    expect(weatherLabelEs('rain')).toBe('Lluvia');
  });

  it('lobby line explains starting is fine with AI filling the gaps', () => {
    expect(lobbyStatusLine(2)).toContain('Sois 2 de 4');
    expect(lobbyStatusLine(2)).toContain('rellena la IA');
    expect(lobbyStatusLine(1)).toContain('1 de 4');
    expect(lobbyStatusLine(1)).toContain('rellena la IA');
    expect(lobbyStatusLine(4)).toContain('4 de 4');
  });

  it('guest line names the host and explains the drawing turn', () => {
    const line = guestWaitingLine('Lucía');
    expect(line).toContain('Lucía');
    expect(line).toContain('dibujar tu trazada');
    expect(guestWaitingLine('')).toContain('el anfitrión');
  });

  it('drawing progress line carries the (X de Y) counter', () => {
    expect(drawingProgressText(2, 3)).toBe(
      'La carrera empieza en cuanto todos estén listos (2 de 3)'
    );
    expect(drawingProgressText(9, 3)).toContain('(3 de 3)');
    expect(drawingProgressText(-1, 3)).toContain('(0 de 3)');
  });
});
