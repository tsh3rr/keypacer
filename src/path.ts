import type { Corpus } from './corpus';
import {
  CAPITALS, DEFAULT_DRILL_PARAMS, barGap, blockingKeys, sentencesReady, stepStats, unlockSteps,
  type CurriculumState, type DrillKind, type DrillParams,
} from './drill';
import type { WeaknessModel } from './weakness';

/**
 * Where the learner is, for display only: the stages of the unlock ladder,
 * what the next unlock waits on, and the rhythm of drills in a session.
 * Reads the curriculum; never changes it.
 */

export type StageId = 'letters' | 'capitals' | 'punctuation' | 'digits';

export interface Stage {
  id: StageId;
  /** Steps unlocked in this stage, and how many it has. */
  done: number;
  total: number;
  state: 'done' | 'current' | 'locked';
}

export interface PathSummary {
  stages: Stage[];
  /** The step that unlocks next, or null when everything is unlocked. */
  next: string | null;
  /** Unlocked steps that already meet the unlock bar, of all unlocked steps. */
  ready: number;
  unlocked: number;
  /** Unlocked steps still below the bar, in unlock order. */
  blocking: string[];
  /** Why each blocking step is below the bar, worst first; empty without a model. */
  gaps: StepGap[];
  /** Letters unlocked, and how many sentence drills need. */
  letters: number;
  sentenceLetters: number;
  sentencesOpen: boolean;
}

/**
 * Why a step holds up the next unlock. One reason per step, the one to work on
 * first: errors before speed, since speed only counts once a key is accurate.
 */
export interface StepGap {
  step: string;
  reason: 'errors' | 'slow' | 'few';
  errorRate: number;
  latencyMs: number;
  targetMs: number;
  /** The step's highest allowed error rate (looser for a long-stuck step). */
  maxErrorRate: number;
}

/** The blocking steps with their reason, errors first (most errors first), then slowest, then least practised. */
export function stepGaps(model: WeaknessModel, state: CurriculumState, blocking: readonly string[], p: DrillParams = DEFAULT_DRILL_PARAMS): StepGap[] {
  const order = { errors: 0, slow: 1, few: 2 };
  return blocking
    .map((step): StepGap => {
      const stats = stepStats(model, step, state);
      const gap = barGap(stats, state, p);
      const reason = gap.errors ? 'errors' : gap.slow ? 'slow' : 'few';
      return { step, reason, errorRate: stats?.errorRate ?? 0, latencyMs: stats?.latencyMs ?? 0, targetMs: gap.targetMs, maxErrorRate: gap.maxErrorRate };
    })
    .sort((a, b) =>
      order[a.reason] - order[b.reason]
      || (a.reason === 'errors' ? b.errorRate - a.errorRate : a.reason === 'slow' ? b.latencyMs / b.targetMs - a.latencyMs / a.targetMs : 0));
}

/** An unlocked letter ranked for targeted practice, with why it is weak. */
export interface WeakLetter extends StepGap {
  /** It holds up the next unlock. */
  blocking: boolean;
  /** How far from the bar: 1 is right at it, above 1 is short of it. */
  shortfall: number;
}

/**
 * Every unlocked letter, weakest first: the ones blocking the next unlock
 * ahead (in `stepGaps` order), then the rest by how close they are to falling
 * short of the bar (error rate against its bar, or time per key against its bar).
 */
export function weakLetters(model: WeaknessModel, state: CurriculumState, p: DrillParams = DEFAULT_DRILL_PARAMS): WeakLetter[] {
  const letters = state.unlocked.filter(isLetter);
  const blocking = blockingKeys(model, state, p).filter(isLetter);
  const gaps = stepGaps(model, state, blocking, p);
  const shortfall = (g: StepGap) => Math.max(g.errorRate / g.maxErrorRate, g.latencyMs / g.targetMs);
  const ahead = gaps.map((g) => ({ ...g, blocking: true, shortfall: shortfall(g) }));
  const rest = letters
    .filter((k) => !blocking.includes(k))
    .map((step): WeakLetter => {
      const stats = stepStats(model, step, state);
      const gap = barGap(stats, state, p);
      const g: StepGap = {
        step, reason: 'errors', errorRate: stats?.errorRate ?? 0, latencyMs: stats?.latencyMs ?? 0, targetMs: gap.targetMs, maxErrorRate: gap.maxErrorRate,
      };
      if (g.latencyMs / g.targetMs > g.errorRate / g.maxErrorRate) g.reason = 'slow';
      return { ...g, blocking: false, shortfall: shortfall(g) };
    })
    .sort((a, b) => b.shortfall - a.shortfall);
  return [...ahead, ...rest];
}

const isLetter = (c: string) => /^\p{L}$/u.test(c);
const isDigit = (c: string) => /^\p{Nd}$/u.test(c);

/** The stage a step belongs to. */
export function stageOf(step: string): StageId {
  if (step === CAPITALS) return 'capitals';
  if (isLetter(step)) return 'letters';
  if (isDigit(step)) return 'digits';
  return 'punctuation';
}

export function learningPath(
  state: CurriculumState,
  corpus: Corpus,
  model: WeaknessModel | null,
  p: DrillParams = DEFAULT_DRILL_PARAMS,
): PathSummary {
  const steps = unlockSteps(corpus, state.layout);
  const unlocked = new Set(state.unlocked);
  const next = steps.find((s) => !unlocked.has(s)) ?? null;
  const ids: StageId[] = ['letters', 'capitals', 'punctuation', 'digits'];
  const current = next === null ? null : stageOf(next);
  const stages = ids
    .map((id) => {
      const inStage = steps.filter((s) => stageOf(s) === id);
      const done = inStage.filter((s) => unlocked.has(s)).length;
      return { id, done, total: inStage.length };
    })
    .filter((s) => s.total > 0)
    .map((s): Stage => ({
      ...s,
      state: s.done === s.total ? 'done' : s.id === current ? 'current' : 'locked',
    }));
  const blocking = model ? blockingKeys(model, state, p) : [...state.unlocked];
  const letters = state.unlocked.filter(isLetter).length;
  return {
    stages,
    next,
    ready: state.unlocked.length - blocking.length,
    unlocked: state.unlocked.length,
    blocking,
    gaps: model ? stepGaps(model, state, blocking, p) : [],
    letters,
    sentenceLetters: p.sentenceMinLetters,
    sentencesOpen: sentencesReady(state, corpus, p),
  };
}

export interface PlanStep {
  kind: DrillKind;
  state: 'done' | 'current' | 'upcoming' | 'locked';
}

/**
 * The drills of the current round, in order: the warm-up if this session
 * had one, `focusEvery` core drills, a focus burst, then a sentence drill
 * (locked until sentences open). Mirrors `nextKind`.
 */
export function sessionPlan(
  state: CurriculumState,
  current: DrillKind,
  opts: { warmedUp: boolean; sentencesOpen: boolean },
  p: DrillParams = DEFAULT_DRILL_PARAMS,
): PlanStep[] {
  const round: DrillKind[] = [
    ...(opts.warmedUp || current === 'warmup' ? ['warmup' as const] : []),
    ...Array.from({ length: p.focusEvery }, () => 'core' as const),
    'focus',
    'sentence',
  ];
  // Index of the current drill in the round.
  const coresDone = state.coreDrills % p.focusEvery;
  const firstCore = round.indexOf('core');
  const at =
    current === 'warmup' ? 0
    : current === 'core' ? firstCore + coresDone
    : current === 'focus' ? round.indexOf('focus')
    : round.indexOf('sentence');
  return round.map((kind, i) => ({
    kind,
    state: kind === 'sentence' && !opts.sentencesOpen ? 'locked' : i < at ? 'done' : i === at ? 'current' : 'upcoming',
  }));
}
