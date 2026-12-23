import { fingerFor, fingerId } from './fingers';
import { howToType } from './layouts';
import type { TargetLetter } from './targetView';

/**
 * Targeted practice by finger: groups the learner's letters by the finger
 * that types them, so a block can drill every key of one or two weak
 * fingers. Pure logic over the picker's letters, no DOM.
 */

/** The eight typing fingers, left pinky to right pinky; the thumbs only press Space. */
export const FINGER_IDS = [
  'left-pinky', 'left-ring', 'left-middle', 'left-index',
  'right-index', 'right-middle', 'right-ring', 'right-pinky',
] as const;
export type FingerId = (typeof FINGER_IDS)[number];

export interface TargetFinger {
  id: FingerId;
  /** Its unlocked letters, weakest first. */
  letters: TargetLetter[];
  /** Mean error rate of its letters, 0–1. */
  errorRate: number;
  /** Mean time per key of its letters, in ms. */
  latencyMs: number;
  /** Mean of its letters' bars. */
  maxErrorRate: number;
  targetMs: number;
  /** What its number shows: errors, or time per key when that is further from the bar. */
  reason: 'errors' | 'slow';
  /** Letters on it that hold up the next unlock. */
  blocking: number;
  /** How far from the bar: 1 is right at it, above 1 is short of it. */
  shortfall: number;
}

/** `blocking` picks the fingers holding up the next unlock; a number that many of the weakest; a list those fingers. */
export type FingerChoice = 'blocking' | number | FingerId[];

/** The finger that types `step` on the layout, or null for the thumbs and letters the layout lacks. */
export function fingerOfLetter(layoutId: string, step: string): FingerId | null {
  const how = howToType(layoutId, step);
  if (!how) return null;
  const f = fingerFor(how.code, layoutId);
  if (!f || f.name === 'thumb') return null;
  return fingerId(f) as FingerId;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Every finger with an unlocked letter, weakest first: the ones blocking the next unlock ahead. */
export function targetFingers(letters: readonly TargetLetter[], layoutId: string): TargetFinger[] {
  const groups = new Map<FingerId, TargetLetter[]>();
  for (const l of letters) {
    const id = fingerOfLetter(layoutId, l.step);
    if (id === null) continue;
    groups.set(id, [...(groups.get(id) ?? []), l]);
  }
  const fingers = [...groups].map(([id, ls]): TargetFinger => {
    const errorRate = mean(ls.map((l) => l.errorRate));
    const latencyMs = mean(ls.map((l) => l.latencyMs));
    const maxErrorRate = mean(ls.map((l) => l.maxErrorRate));
    const targetMs = mean(ls.map((l) => l.targetMs));
    const errors = errorRate / maxErrorRate;
    const slow = targetMs > 0 ? latencyMs / targetMs : 0;
    return {
      id, letters: ls, errorRate, latencyMs, maxErrorRate, targetMs,
      reason: slow > errors ? 'slow' : 'errors',
      blocking: ls.filter((l) => l.blocking).length,
      shortfall: Math.max(errors, slow),
    };
  });
  return fingers.sort((a, b) => b.blocking - a.blocking || b.shortfall - a.shortfall);
}

/** The fingers a choice picks, at most `max`. */
export function chosenFingers(fingers: readonly TargetFinger[], choice: FingerChoice, max = Infinity): TargetFinger[] {
  if (choice === 'blocking') return fingers.filter((f) => f.blocking > 0).slice(0, max);
  if (typeof choice === 'number') return fingers.slice(0, Math.min(choice, max));
  return fingers.filter((f) => choice.includes(f.id)).slice(0, max);
}

/** The choice to start with: the blocking fingers if any, else the weakest one. */
export function defaultFingerChoice(fingers: readonly TargetFinger[]): FingerChoice {
  return fingers.some((f) => f.blocking > 0) ? 'blocking' : 1;
}

/** A chosen list with `id` added or taken out, at most `max` long (the oldest pick makes room). */
export function toggleFinger(current: readonly FingerId[], id: FingerId, max: number): FingerId[] {
  if (current.includes(id)) return current.filter((f) => f !== id);
  return [...current, id].slice(-max);
}

/**
 * The finger the blocking letters gather on: at least two of them on one
 * finger, and more there than on any other. Null when they are spread out,
 * then single letters are the better drill.
 */
export function clusteredFinger(fingers: readonly TargetFinger[]): TargetFinger | null {
  const [first, second] = [...fingers].sort((a, b) => b.blocking - a.blocking);
  if (!first || first.blocking < 2) return null;
  if (second && second.blocking === first.blocking) return null;
  return first;
}
