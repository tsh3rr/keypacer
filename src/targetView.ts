import { pct, t } from './i18n';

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

export interface PickerData {
  /** Weakest first, blocking letters ahead of the rest. */
  letters: TargetLetter[];
  /** Key cap of the next unlock, or null when everything is unlocked. */
  next: string | null;
  choice: TargetChoice;
  maxLetters: number;
  drills: number;
  minutes: number;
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
  private anchor: HTMLElement | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly onStart: (letters: TargetLetter[]) => void,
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
    const picked = chosenLetters(d.letters, d.choice, d.maxLetters);
    const blockingCount = d.letters.filter((l) => l.blocking).length;

    const head = el('div', 'tp-head');
    head.append(el('h2', '', t('target.title')));
    const close = el('button', 'icon-btn', '✕');
    close.type = 'button';
    close.setAttribute('aria-label', t('target.close'));
    close.addEventListener('click', () => this.close());
    head.append(close);

    const seg = el('div', 'tp-seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', t('target.which'));
    const option = (choice: TargetChoice, label: string) => {
      const b = el('button', 'tp-opt' + (choice === 'blocking' ? ' tp-blocking' : ''), label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(d.choice === choice));
      b.addEventListener('click', () => {
        d.choice = choice;
        this.render();
        this.root.querySelector<HTMLButtonElement>(`.tp-opt[aria-checked="true"]`)?.focus();
      });
      seg.append(b);
    };
    if (blockingCount > 0 && d.next) option('blocking', t('target.blocking', { next: d.next, n: Math.min(blockingCount, d.maxLetters) }));
    const most = Math.min(d.maxLetters, d.letters.length);
    for (let n = 1; n <= most; n++) option(n, String(n));

    const list = el('div', 'tp-list');
    for (const l of picked) {
      list.append(
        el('kbd', '', l.label),
        el('span', 'tp-why', t(`target.why.${l.reason}`)),
        el('span', `tp-val ${l.reason}`, letterValue(l)),
      );
    }

    const foot = el('div', 'tp-foot');
    foot.append(el('span', 'tp-meta', t('target.length', { n: d.drills, min: d.minutes })));
    const go = el('button', 'tp-go', t('target.start'));
    go.type = 'button';
    go.disabled = picked.length === 0;
    go.addEventListener('click', () => {
      this.close(false);
      this.onStart(picked);
    });
    foot.append(go);

    this.root.replaceChildren(
      head,
      el('p', 'tp-sub', t('target.sub')),
      el('div', 'tp-label', t('target.which')),
      seg,
      el('div', 'tp-label', t('target.picked')),
      list,
      foot,
    );
  }
}

/** The bar shown instead of the coach bar while a block runs. */
export function renderTargetBar(
  root: HTMLElement,
  d: { letters: string[]; done: number; total: number; finished: boolean },
  onEnd: (() => void) | null,
): void {
  const name = el('b', 'tb-name');
  name.append(targetIcon(), t('target.mode'));
  const dots = el('span', 'tb-dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < d.total; i++) dots.append(el('i', i < d.done ? 'done' : i === d.done && !d.finished ? 'current' : ''));
  const parts: HTMLElement[] = [name, el('span', 'tb-letters', d.letters.join(' · ')), dots];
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
