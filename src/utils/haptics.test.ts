import { afterEach, describe, expect, it, vi } from 'vitest';
import { haptics } from './haptics';

// haptics is a thin pattern table over navigator.vibrate. These tests pin the
// exact patterns (they are part of the game's tactile language) and the
// graceful no-op contract on devices without vibration (iOS, desktop).

const originalVibrate = navigator.vibrate;

afterEach(() => {
  Object.defineProperty(navigator, 'vibrate', {
    value: originalVibrate,
    configurable: true
  });
  vi.restoreAllMocks();
});

function stubVibrate() {
  const vibrate = vi.fn(() => true);
  Object.defineProperty(navigator, 'vibrate', {
    value: vibrate,
    configurable: true
  });
  return vibrate;
}

describe('haptics patterns', () => {
  it('fires the documented pattern for each cue', () => {
    const vibrate = stubVibrate();

    haptics.lightTap();
    expect(vibrate).toHaveBeenLastCalledWith(10);

    haptics.sectorPass();
    expect(vibrate).toHaveBeenLastCalledWith(18);

    haptics.countdownTick();
    expect(vibrate).toHaveBeenLastCalledWith(22);

    haptics.countdownGo();
    expect(vibrate).toHaveBeenLastCalledWith([35, 30, 55]);

    haptics.finishLap();
    expect(vibrate).toHaveBeenLastCalledWith([25, 35, 25]);

    haptics.errorBuzz();
    expect(vibrate).toHaveBeenLastCalledWith([40, 25, 40]);

    haptics.collisionImpact();
    expect(vibrate).toHaveBeenLastCalledWith([45, 20, 65]);

    expect(vibrate).toHaveBeenCalledTimes(7);
  });

  it('is a silent no-op when navigator.vibrate is unavailable', () => {
    Object.defineProperty(navigator, 'vibrate', {
      value: undefined,
      configurable: true
    });
    expect(() => {
      haptics.lightTap();
      haptics.countdownGo();
      haptics.collisionImpact();
    }).not.toThrow();
  });

  it('swallows vibration errors instead of breaking the game loop', () => {
    Object.defineProperty(navigator, 'vibrate', {
      value: () => {
        throw new Error('blocked');
      },
      configurable: true
    });
    expect(() => haptics.errorBuzz()).not.toThrow();
  });
});
