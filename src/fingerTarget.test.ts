import { describe, expect, it } from 'vitest';
import {
  chosenFingers, clusteredFinger, defaultFingerChoice, fingerOfLetter, targetFingers, toggleFinger,
} from './fingerTarget';
import type { TargetLetter } from './targetView';

const letter = (step: string, errorRate: number, blocking = false, latencyMs = 300): TargetLetter => ({
  step, label: step.toUpperCase(), reason: 'errors', errorRate, latencyMs, targetMs: 500, maxErrorRate: 0.045, blocking,
});

describe('fingerOfLetter', () => {
  it('follows the physical key, so y and z swap fingers on QWERTZ', () => {
    expect(fingerOfLetter('qwertz-de', 'y')).toBe('left-pinky');
    expect(fingerOfLetter('qwertz-de', 'z')).toBe('right-index');
    expect(fingerOfLetter('qwertz-de', 's')).toBe('left-ring');
    expect(fingerOfLetter('qwertz-de', 'ö')).toBe('right-pinky');
  });
  it('leaves out what the layout cannot type', () => {
    expect(fingerOfLetter('qwertz-de', 'ł')).toBeNull();
  });
});

describe('targetFingers', () => {
  const letters = [
    letter('w', 0.09, true), letter('s', 0.074, true), letter('e', 0.01), letter('d', 0.012), letter('p', 0.05),
  ];
  const fingers = targetFingers(letters, 'qwertz-de');

  it('groups letters by finger, blocking fingers first', () => {
    expect(fingers.map((f) => f.id)).toEqual(['left-ring', 'right-pinky', 'left-middle']);
    expect(fingers[0].letters.map((l) => l.step)).toEqual(['w', 's']);
    expect(fingers[0].blocking).toBe(2);
    expect(fingers[0].errorRate).toBeCloseTo(0.082);
  });

  it('picks by choice', () => {
    expect(chosenFingers(fingers, 'blocking').map((f) => f.id)).toEqual(['left-ring']);
    expect(chosenFingers(fingers, 2).map((f) => f.id)).toEqual(['left-ring', 'right-pinky']);
    expect(chosenFingers(fingers, ['left-middle', 'right-pinky']).map((f) => f.id)).toEqual(['right-pinky', 'left-middle']);
    expect(defaultFingerChoice(fingers)).toBe('blocking');
    expect(defaultFingerChoice(targetFingers([letter('e', 0.01)], 'qwertz-de'))).toBe(1);
  });

  it('finds a finger the blocking letters gather on', () => {
    expect(clusteredFinger(fingers)?.id).toBe('left-ring');
    const spread = targetFingers([letter('w', 0.09, true), letter('p', 0.09, true)], 'qwertz-de');
    expect(clusteredFinger(spread)).toBeNull();
  });
});

describe('toggleFinger', () => {
  it('adds and removes, the oldest pick making room', () => {
    expect(toggleFinger(['left-ring'], 'right-ring', 2)).toEqual(['left-ring', 'right-ring']);
    expect(toggleFinger(['left-ring', 'right-ring'], 'left-ring', 2)).toEqual(['right-ring']);
    expect(toggleFinger(['left-ring', 'right-ring'], 'left-index', 2)).toEqual(['right-ring', 'left-index']);
  });
});
