import {
  FINGER_IDS, chosenFingers, toggleFinger, type FingerChoice, type FingerId, type TargetFinger,
} from './fingerTarget';
import { pct, t, type MessageKey } from './i18n';

/**
 * Targeted practice ("Gezielt üben"), the display side: the picker that
 * chooses which weak letters to drill, the bar shown instead of the coach
 * bar while a block runs, the live line of how each letter does in the
 * block, and the summary at the end. Pure display; main.ts runs the block.
 */

/** One letter the learner may pick, with why it is weak. */
export interface TargetLetter {
  /** The letter itself, as the drill uses it. */
  step: string;
  /** Its key cap, e.g. "E". */
  label: string;
  reason: 'errors' | 'slow' | 'few';
  errorRate: number;
  latencyMs: number;
  targetMs: number;
  maxErrorRate: number;
  /** It holds up the next unlock. */
  blocking: boolean;
}

/** `blocking` picks the letters holding up the next unlock; a number picks that many of the weakest. */
export type TargetChoice = 'blocking' | number;

/** How a block runs, picked under "More options". */
export interface TargetSetup {
  /** Short drills in the block. */
  drills: number;
  /** Clean: slow and accurate, errors count. Speed: once accurate, time per key counts. */
  goal: 'clean' | 'speed';
  /** Real words, or made-up words for the most practice per word. */
  text: 'words' | 'pseudo';
}

export const DRILL_COUNTS = [3, 5, 8] as const;
export const DEFAULT_SETUP: Readonly<TargetSetup> = Object.freeze({ drills: 5, goal: 'clean', text: 'words' });
const SETUP_KEY = 'typing-trainer.target-setup';

/** The options picked last time, or the defaults. */
export function loadTargetSetup(): TargetSetup {
  try {
    const raw = JSON.parse(localStorage.getItem(SETUP_KEY) ?? '{}') as Partial<TargetSetup>;
    return {
      drills: DRILL_COUNTS.includes(raw.drills as 3) ? raw.drills! : DEFAULT_SETUP.drills,
      goal: raw.goal === 'speed' ? 'speed' : 'clean',
      text: raw.text === 'pseudo' ? 'pseudo' : 'words',
    };
  } catch {
    return { ...DEFAULT_SETUP };
  }
}

function saveTargetSetup(setup: TargetSetup): void {
  try { localStorage.setItem(SETUP_KEY, JSON.stringify(setup)); } catch { /* not remembered */ }
}

/** What the picker hands over to start a block. */
export interface TargetStart {
  letters: TargetLetter[];
  /** The fingers picked, or null when letters were picked. */
  fingers: FingerId[] | null;
  setup: TargetSetup;
}

export interface PickerData {
  /** Weakest first, blocking letters ahead of the rest. */
  letters: TargetLetter[];
  /** Fingers with an unlocked letter, weakest first. */
  fingers: TargetFinger[];
  /** Key cap of the next unlock, or null when everything is unlocked. */
  next: string | null;
  mode: 'letters' | 'fingers';
  choice: TargetChoice;
  fingerChoice: FingerChoice;
  maxLetters: number;
  maxFingers: number;
  setup: TargetSetup;
  /** Seconds per drill, for the block's length in minutes. */
  drillSeconds: number;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2">' +
  '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>';

/** The target icon, for buttons that open targeted practice. */
export function targetIcon(): HTMLElement {
  const span = el('span', 'target-icon');
  span.innerHTML = ICON;
  return span;
}

/** An error rate with a decimal below 10 %, so 4.4 % does not read as the 4 % bar. */
const rate = (r: number) => pct(r, r < 0.1 ? 1 : 0);

/** What a letter's number is: its error rate, its time per key, or nothing when it has too few tries. */
export function letterValue(l: Pick<TargetLetter, 'reason' | 'errorRate' | 'latencyMs'>): string {
  if (l.reason === 'slow') return t('gate.ms', { ms: Math.round(l.latencyMs) });
  if (l.reason === 'few') return '';
  return rate(l.errorRate);
}

/** The letters a choice picks. */
export function chosenLetters(letters: readonly TargetLetter[], choice: TargetChoice, max: number): TargetLetter[] {
  if (choice === 'blocking') return letters.filter((l) => l.blocking).slice(0, max);
  return letters.slice(0, Math.min(choice, max));
}

/** The choice to start with: the blocking letters if any, else the three weakest. */
export function defaultChoice(letters: readonly TargetLetter[]): TargetChoice {
  return letters.some((l) => l.blocking) ? 'blocking' : 3;
}

/**
 * The picker: how many letters, which ones they are and why, and a start
 * button. Opens below `anchor` (or centred near the top without one).
 */
export class TargetPicker {
  private data: PickerData | null = null;
  private moreOpen = false;
  private anchor: HTMLElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly onStart: (start: TargetStart) => void,
    private readonly onClose: () => void,
  ) {
    root.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => this.close(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    }, true);
    window.addEventListener('resize', () => this.place());
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(data: PickerData, anchor: HTMLElement | null): void {
    this.data = data;
    this.anchor = anchor;
    this.render();
    this.root.hidden = false;
    this.place();
    this.root.querySelector<HTMLButtonElement>('.tp-go')?.focus();
  }

  close(refocus = true): void {
    if (!this.isOpen) return;
    this.root.hidden = true;
    if (refocus) this.onClose();
  }

  private place(): void {
    if (!this.isOpen) return;
    const margin = 12;
    const w = Math.min(460, window.innerWidth - 2 * margin);
    this.root.style.width = `${w}px`;
    const r = this.anchor?.getBoundingClientRect();
    const centre = r ? r.left + r.width / 2 : window.innerWidth / 2;
    const left = Math.max(margin, Math.min(window.innerWidth - margin - w, centre - w / 2));
    this.root.style.left = `${left + window.scrollX}px`;
    this.root.style.top = `${(r ? r.bottom + 8 : 120) + window.scrollY}px`;
  }

  private render(): void {
    const d = this.data!;
    const fingersMode = d.mode === 'fingers';
    const pickedFingers = fingersMode ? chosenFingers(d.fingers, d.fingerChoice, d.maxFingers) : [];
    const picked = fingersMode ? pickedFingers.flatMap((f) => f.letters) : chosenLetters(d.letters, d.choice, d.maxLetters);
    const refocus = (sel: string) => this.root.querySelector<HTMLElement>(sel)?.focus();

    const head = el('div', 'tp-head');
    head.append(el('h2', '', t('target.title')));
    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', t('target.close'));
    close.addEventListener('click', () => this.close());
    head.append(close);

    const parts: HTMLElement[] = [head];
    if (d.fingers.length > 0) {
      const modes = el('div', 'segmented tp-modes');
      modes.setAttribute('role', 'radiogroup');
      for (const mode of ['letters', 'fingers'] as const) {
        const b = el('button', 'tp-mode', t(mode === 'letters' ? 'target.modeLetters' : 'target.modeFingers'));
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(d.mode === mode));
        b.addEventListener('click', () => {
          d.mode = mode;
          this.render();
          refocus('.tp-mode[aria-checked="true"]');
        });
        modes.append(b);
      }
      parts.push(modes);
    }
    parts.push(el('p', 'tp-sub', t(fingersMode ? 'target.subFingers' : 'target.sub')));

    const seg = el('div', 'tp-seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', t(fingersMode ? 'target.whichFingers' : 'target.which'));
    const option = (checked: boolean, blocking: boolean, label: string, pick: () => void) => {
      const b = el('button', 'tp-opt' + (blocking ? ' tp-blocking' : ''), label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(checked));
      b.addEventListener('click', () => {
        pick();
        this.render();
        refocus('.tp-seg .tp-opt[aria-checked="true"]');
      });
      seg.append(b);
    };
    if (fingersMode) {
      const blockingCount = d.fingers.filter((f) => f.blocking > 0).length;
      if (blockingCount > 0 && d.next) {
        option(d.fingerChoice === 'blocking', true, t('target.blocking', { next: d.next, n: Math.min(blockingCount, d.maxFingers) }), () => { d.fingerChoice = 'blocking'; });
      }
      for (let n = 1; n <= Math.min(d.maxFingers, d.fingers.length); n++) option(d.fingerChoice === n, false, String(n), () => { d.fingerChoice = n; });
    } else {
      const blockingCount = d.letters.filter((l) => l.blocking).length;
      if (blockingCount > 0 && d.next) {
        option(d.choice === 'blocking', true, t('target.blocking', { next: d.next, n: Math.min(blockingCount, d.maxLetters) }), () => { d.choice = 'blocking'; });
      }
      for (let n = 1; n <= Math.min(d.maxLetters, d.letters.length); n++) option(d.choice === n, false, String(n), () => { d.choice = n; });
    }
    parts.push(el('div', 'tp-label', t(fingersMode ? 'target.whichFingers' : 'target.which')), seg);

    if (fingersMode) {
      const chosen = new Set(pickedFingers.map((f) => f.id));
      parts.push(handsPicker(d.fingers, chosen, (id) => {
        d.fingerChoice = toggleFinger(pickedFingers.map((f) => f.id), id, d.maxFingers);
        this.render();
        refocus(`.tp-hands [data-finger="${id}"]`);
      }));
    }

    const list = el('div', 'tp-list');
    if (fingersMode) {
      for (const f of pickedFingers) {
        const keys = el('span', 'tp-keys');
        for (const l of f.letters) keys.append(el('kbd', '', l.label));
        list.append(keys, el('span', 'tp-why', t(`finger.${f.id}`)), el('span', `tp-val ${f.reason}`, fingerValue(f)));
      }
    } else {
      for (const l of picked) {
        list.append(
          el('kbd', '', l.label),
          el('span', 'tp-why', t(`target.why.${l.reason}`)),
          el('span', `tp-val ${l.reason}`, letterValue(l)),
        );
      }
    }
    parts.push(el('div', 'tp-label', t('target.picked')), list);
    parts.push(this.options(d, picked));

    const foot = el('div', 'tp-foot');
    const minutes = Math.max(1, Math.round((d.setup.drills * d.drillSeconds) / 60));
    foot.append(el('span', 'tp-meta', t('target.length', { n: d.setup.drills, min: minutes })));
    const go = el('button', 'tp-go', t('target.start'));
    go.type = 'button';
    go.disabled = picked.length === 0;
    go.addEventListener('click', () => {
      this.close(false);
      saveTargetSetup(d.setup);
      this.onStart({ letters: picked, fingers: fingersMode ? pickedFingers.map((f) => f.id) : null, setup: { ...d.setup } });
    });
    foot.append(go);
    parts.push(foot);

    this.root.replaceChildren(...parts);
  }

  /** "More options": length, goal and kind of text, folded away unless changed. */
  private options(d: PickerData, picked: readonly TargetLetter[]): HTMLElement {
    const more = el('details', 'tp-more');
    more.open = this.moreOpen;
    more.addEventListener('toggle', () => { this.moreOpen = more.open; });
    more.append(el('summary', '', t('target.more')));
    // Speed only once the letters are accurate: practising speed on misses drills the misses.
    const accurate = picked.length > 0 && picked.every((l) => l.errorRate <= l.maxErrorRate);
    if (!accurate && d.setup.goal === 'speed') d.setup.goal = 'clean';
    const row = <V extends string | number>(label: string, values: readonly V[], current: V, name: (v: V) => string, set: (v: V) => void, disabled?: (v: V) => string | null) => {
      const r = el('div', 'tp-opt-row');
      const seg = el('div', 'tp-seg');
      seg.setAttribute('role', 'radiogroup');
      seg.setAttribute('aria-label', label);
      for (const v of values) {
        const b = el('button', 'tp-opt', name(v));
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(v === current));
        const why = disabled?.(v) ?? null;
        if (why) {
          b.disabled = true;
          b.title = why;
        }
        b.addEventListener('click', () => {
          set(v);
          this.render();
          this.root.querySelector<HTMLElement>(`.tp-opt-row [aria-label="${label}"] .tp-opt[aria-checked="true"]`)?.focus();
        });
        seg.append(b);
      }
      r.append(el('span', 'tp-opt-name', label), seg);
      more.append(r);
    };
    const lengths: MessageKey[] = ['target.optShort', 'target.optNormal', 'target.optLong'];
    row(t('target.optLength'), DRILL_COUNTS, d.setup.drills as (typeof DRILL_COUNTS)[number], (n) => t(lengths[DRILL_COUNTS.indexOf(n)], { n }), (n) => { d.setup.drills = n; });
    row(t('target.optGoal'), ['clean', 'speed'] as const, d.setup.goal, (g) => t(g === 'clean' ? 'target.goalClean' : 'target.goalSpeed'), (g) => { d.setup.goal = g; },
      (g) => (g === 'speed' && !accurate ? t('target.goalSpeedLater') : null));
    row(t('target.optText'), ['words', 'pseudo'] as const, d.setup.text, (x) => t(x === 'words' ? 'target.textWords' : 'target.textPseudo'), (x) => { d.setup.text = x; });
    return more;
  }
}

/** A finger's number: its mean error rate, or its mean time per key when that is further from the bar. */
export function fingerValue(f: Pick<TargetFinger, 'reason' | 'errorRate' | 'latencyMs'>): string {
  return f.reason === 'slow' ? t('gate.ms', { ms: Math.round(f.latencyMs) }) : rate(f.errorRate);
}

const svgNS = 'http://www.w3.org/2000/svg';
const svgEl = (tag: string, attrs: Record<string, string | number>) => {
  const e = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};
const FINGER_HEIGHT: Record<string, number> = { pinky: 58, ring: 78, middle: 88, index: 76 };

/**
 * Two hands of four fingers each, drawn as buttons. `fill` gives each
 * finger its class (finger colour or heat), `mark` the small number above it.
 */
export function drawHands(
  fill: (id: FingerId) => string,
  opts: { selected?: ReadonlySet<FingerId>; mark?: (id: FingerId) => { text: string; cls: string } | null; label: (id: FingerId) => string; onPick?: (id: FingerId) => void },
): HTMLElement {
  const box = el('div', 'tp-hands');
  const svg = svgEl('svg', { viewBox: '0 -24 380 154', class: 'tp-hands-svg' });
  const W = 34;
  const GAP = 8;
  FINGER_IDS.forEach((id, i) => {
    const hand = i < 4 ? 0 : 1;
    const name = id.split('-')[1];
    const x = (hand === 0 ? 10 : 200) + (i % 4) * (W + GAP);
    const h = FINGER_HEIGHT[name];
    const y = 100 - h;
    const sel = opts.selected?.has(id) ?? false;
    const g = svgEl('g', { class: `tp-finger${sel ? ' sel' : ''}${opts.onPick ? ' pick' : ''}`, 'data-finger': id });
    g.append(svgEl('rect', { x, y, width: W, height: h + 14, rx: 16, class: `tp-finger-body ${fill(id)}` }));
    const mark = opts.mark?.(id);
    if (mark) {
      const tx = svgEl('text', { x: x + W / 2, y: y - 8, 'text-anchor': 'middle', class: `tp-finger-mark ${mark.cls}` });
      tx.textContent = mark.text;
      g.append(tx);
    }
    if (sel) {
      g.append(svgEl('circle', { cx: x + W / 2, cy: y + 16, r: 9, class: 'tp-finger-check' }));
      g.append(svgEl('path', { d: `M${x + W / 2 - 4} ${y + 16} l3 3 l5 -6`, class: 'tp-finger-tick' }));
    }
    const title = svgEl('title', {});
    title.textContent = opts.label(id);
    g.append(title);
    if (opts.onPick) {
      g.setAttribute('role', 'checkbox');
      g.setAttribute('aria-checked', String(sel));
      g.setAttribute('aria-label', opts.label(id));
      g.setAttribute('tabindex', '0');
      const pick = opts.onPick;
      g.addEventListener('click', () => pick(id));
      g.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') {
          e.preventDefault();
          pick(id);
        }
      });
    } else {
      g.setAttribute('role', 'img');
      g.setAttribute('aria-label', opts.label(id));
    }
    svg.append(g);
  });
  for (const [x, label] of [[90, t('target.handLeft')], [280, t('target.handRight')]] as const) {
    svg.append(svgEl('rect', { x: x - 82, y: 112, width: 164, height: 14, rx: 7, class: 'tp-palm' }));
    const tx = svgEl('text', { x, y: -10, 'text-anchor': 'middle', class: 'tp-hand-name' });
    tx.textContent = label;
    svg.append(tx);
  }
  box.append(svg);
  return box;
}

/** The hands in the picker: chosen fingers ticked, weak ones with their number. */
function handsPicker(fingers: readonly TargetFinger[], chosen: ReadonlySet<FingerId>, onPick: (id: FingerId) => void): HTMLElement {
  const byId = new Map(fingers.map((f) => [f.id, f]));
  return drawHands((id) => `fg-${id}${byId.has(id) ? '' : ' off'}`, {
    selected: chosen,
    mark: (id) => {
      const f = byId.get(id);
      return f && f.shortfall > 1 ? { text: fingerValue(f), cls: f.reason } : null;
    },
    label: (id) => {
      const f = byId.get(id);
      return f ? `${t(`finger.${id}`)}: ${f.letters.map((l) => l.label).join(' ')}` : t(`finger.${id}`);
    },
    onPick: (id) => { if (byId.has(id)) onPick(id); },
  });
}

/** The bar shown instead of the coach bar while a block runs. */
export function renderTargetBar(
  root: HTMLElement,
  d: { letters: string[]; done: number; total: number; finished: boolean; fingers?: string | null },
  onEnd: (() => void) | null,
): void {
  const name = el('b', 'tb-name');
  name.append(targetIcon(), t('target.mode'));
  const dots = el('span', 'tb-dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < d.total; i++) dots.append(el('i', i < d.done ? 'done' : i === d.done && !d.finished ? 'current' : ''));
  const parts: HTMLElement[] = [name];
  if (d.fingers) parts.push(el('span', 'tb-fingers', d.fingers));
  parts.push(el('span', 'tb-letters', d.letters.join(' · ')), dots);
  parts.push(el('span', 'tb-step', d.finished ? t('target.finished') : t('target.step', { n: Math.min(d.done + 1, d.total), total: d.total })));
  if (onEnd) {
    const end = el('button', 'tb-end', t('target.end'));
    end.type = 'button';
    end.addEventListener('click', onEnd);
    parts.push(end);
  }
  root.replaceChildren(...parts);
  root.hidden = false;
}

export interface LiveRow {
  label: string;
  /** The number before the block, as shown. */
  before: string;
  /** The number in this block so far, as shown, or null before the letter was typed. */
  now: string | null;
  /** The block's number already meets the bar. */
  ok: boolean;
}

/** The line above the text in a block: each letter's number before it and in it so far. */
export function renderTargetLive(root: HTMLElement, rows: readonly LiveRow[]): void {
  const parts: (HTMLElement | string)[] = [el('span', 'tl-lead', t('target.live'))];
  for (const r of rows) {
    const c = el('span', 'gate-key tl-key');
    c.append(el('kbd', '', r.label), el('small', r.ok ? 'ok' : '', r.now === null ? r.before : `${r.before} → ${r.now}`));
    parts.push(c);
  }
  root.replaceChildren(...parts);
  root.hidden = false;
}

export interface SummaryRow {
  label: string;
  reason: 'errors' | 'slow' | 'few';
  /** Before and after the block: error rate (0–1) for errors and few, ms per key for slow. */
  before: number;
  after: number;
  /** The unlock bar for this number. */
  goal: number;
  met: boolean;
}

export interface SummaryData {
  rows: SummaryRow[];
  drills: number;
  seconds: number;
  /** Key cap of a step unlocked during the block. */
  unlocked: string | null;
  /** Key cap of the next unlock, or null when everything is unlocked. */
  next: string | null;
  /** Letters still holding up the next unlock, as key caps. */
  remaining: string[];
}

const fmt = (reason: SummaryRow['reason'], x: number) => (reason === 'slow' ? t('gate.ms', { ms: Math.round(x) }) : rate(x));

/** The card at the end of a block: each letter before and after, and what to do next. */
export function renderTargetSummary(
  root: HTMLElement,
  d: SummaryData,
  onAgain: (() => void) | null,
  againLabel: string,
  onBack: () => void,
): void {
  const card = el('div', 'rc ts');
  const head = el('div', 'rc-head');
  const title = el('div', 'rc-title');
  const check = el('span', 'rc-check ts-check');
  check.append(targetIcon());
  title.append(check, el('h2', '', t('target.doneTitle')));
  head.append(title);
  card.append(head);
  const min = Math.floor(d.seconds / 60);
  const sec = Math.round(d.seconds % 60);
  card.append(el('p', 'ts-sub', t('target.doneSub', { n: d.drills, time: min > 0 ? t('target.minSec', { min, sec }) : t('target.sec', { sec }) })));

  const rows = el('div', 'ts-rows');
  for (const r of d.rows) {
    const scale = Math.max(r.before, r.after, r.goal) * 1.15 || 1;
    const track = el('div', 'ts-track');
    const was = el('span', 'ts-was');
    was.style.width = `${(r.before / scale) * 100}%`;
    const now = el('span', 'ts-now' + (r.met ? ' ok' : ''));
    now.style.width = `${(r.after / scale) * 100}%`;
    const goal = el('span', 'ts-goal');
    goal.style.left = `${(r.goal / scale) * 100}%`;
    goal.title = t('target.goal', { value: fmt(r.reason, r.goal) });
    track.append(was, now, goal);
    const n = el('span', 'ts-n');
    n.append(`${fmt(r.reason, r.before)} → `, el('b', '', fmt(r.reason, r.after)));
    const near = !r.met && (r.reason === 'slow' ? r.after <= r.goal * 1.15 : r.after <= r.goal * 1.3);
    rows.append(
      el('kbd', '', r.label),
      track,
      n,
      el('span', 'ts-st ' + (r.met ? 'ok' : 'no'), t(r.met ? 'target.met' : near ? 'target.near' : 'target.notYet')),
    );
  }
  card.append(rows);
  card.append(el('p', 'ts-legend', t('target.legend')));

  const note = el('div', 'ts-note');
  if (d.unlocked) {
    note.append(el('b', '', t('target.unlocked', { key: d.unlocked })), ' ', t('target.unlockedMore'));
  } else if (d.next && d.remaining.length) {
    note.append(el('b', '', t('target.remaining', { n: d.remaining.length, next: d.next, keys: d.remaining.join(' ') })), ' ', t('target.mixAdvice'));
  } else {
    note.append(t('target.mixAdvice'));
  }
  card.append(note);

  const foot = el('div', 'rc-foot ts-foot');
  if (onAgain) {
    const again = el('button', 'ts-again', againLabel);
    again.type = 'button';
    again.addEventListener('click', onAgain);
    foot.append(again);
  } else {
    foot.append(el('span'));
  }
  const back = el('button', 'rc-go');
  back.type = 'button';
  back.append(t('target.back'), el('kbd', 'rc-enter', t('result.enter')));
  back.addEventListener('click', onBack);
  foot.append(back);
  card.append(foot);
  root.replaceChildren(card);
  root.hidden = false;
}
