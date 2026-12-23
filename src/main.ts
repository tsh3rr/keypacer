import '@fontsource-variable/jetbrains-mono';
import { TypingSession } from './session';
import { KeystrokeStore, toCsv } from './store';
import { flag, withFlag } from './flags';
import { DEFAULT_LANGUAGE, availableLanguages, getCorpus, guessLanguage, loadCorpus } from './corpus';
import { clearCurriculum, hasAnyCurriculum, loadCurriculum, saveCurriculum } from './curriculum-store';
import {
  CAPITALS, DEFAULT_DRILL_PARAMS, activeHotKeys, afterDrill, blockingKeys, drillFeedback, drillResult, initialCurriculum, isNewSession, meetsBar, modelOptions, needsShift,
  nextDrill, nextKind, offerTarget, sentencesReady, snoozeTarget, stepStats, barGap, targetDrill, tierWpm, unlockSteps, unlockTargetMs,
  type CurriculumChange, type CurriculumState, type Drill, type ItemChange,
} from './drill';
import { firstAttempts, loadWeaknessModel, type WeaknessModel } from './weakness';
import {
  KeyObserver, LAYOUTS, browserLayoutMap, charLabel, detectLayout, getLayout, guessFromLocale, keyLabel, relabelPlan,
} from './layouts';
import { FingerGuide } from './fingerGuide';
import { DEFAULT_FATIGUE_PARAMS, FatigueTracker, type FatigueSignal } from './fatigue';
import { learningPath, sessionPlan, weakLetters, type PathSummary, type StageId } from './path';
import {
  TargetPicker, chosenLetters, defaultChoice, letterValue, loadTargetSetup, renderTargetBar, renderTargetLive, renderTargetSummary,
  type LiveRow, type SummaryRow, type TargetLetter, type TargetSetup, type TargetStart,
} from './targetView';
import { clusteredFinger, defaultFingerChoice, targetFingers, type FingerChoice, type FingerId } from './fingerTarget';
import { renderGateLine, type GateData } from './gateView';
import { renderProgress, revealSection, type ProgressSection, type Range } from './progressView';
import { periodTotals, sessionSummaries, startOfWeek, weakest } from './progress';
import { isoDate, loadShareSpeed, pendingInvite, takeInviteFromUrl, type BuddyStats } from './sync/buddies';
import { BuddiesView, InvitePrompt, type BuddiesDeps } from './sync/buddiesView';
import {
  dailyActiveMs, freshStart, goalNews, goalStreak, loadFreshSeen, loadGoal, loadMastered, loadPlan, loadPlanSeen, newBest, newlyMastered,
  planDue, saveFreshSeen, saveGoal, saveMastered, savePlan, savePlanSeen, type FreshStart,
} from './goals';
import { CoachBar, type CoachData } from './coachView';
import { renderResult, type TargetOffer, type Tone } from './resultCard';
import { extrasStage } from './extrasTest';
import { Onboarding } from './onboarding';
import { takeLandingTest } from './handoff';
import {
  backfillDone, loadBreakRemindersSetting, loadOnboardedSetting, saveOnboardedSetting, loadFingerGuideSetting, loadGuideFadeSetting, loadLanguageSetting, loadLayoutSetting,
  loadShowKeysSetting, loadThemeSetting, loadWordFilterSetting, markBackfillDone, saveBreakRemindersSetting, saveFingerGuideSetting,
  saveGuideFadeSetting, saveLanguageSetting, saveLayoutSetting, saveShowKeysSetting, saveThemeSetting, saveWordFilterSetting,
  loadUiLanguageSetting, saveUiLanguageSetting,
  type LayoutSetting, type Theme,
} from './settings';
import type { KeystrokeEvent, PracticeContext } from './types';
import { setWordFilterEnabled } from './wordfilter';
import {
  MAIN_KEYBOARD, MAX_KEYBOARDS, MAX_NAME_LENGTH, activeKeyboard, keyboardWithLayout, loadKeyboardSettings,
  loadKeyboards, mainKeyboard, newKeyboardId, saveKeyboardSettings, saveKeyboards, visibleKeyboards, type KeyboardProfile,
} from './keyboards';
import { Account } from './sync/account';
import { AccountView, benefits } from './sync/accountView';
import { ProfileView } from './sync/profileView';
import {
  UI_LANGUAGES, applyTranslations, guessUiLanguage, isUiLanguage, num, onUiLanguageChange, pct, pctBar, setUiLanguage, t, tMaybe, tNodes, uiLanguage,
} from './i18n';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const textEl = $('text');
const inputEl = $<HTMLTextAreaElement>('input');
const logRows = $('log-rows');
const logSummary = $('log-summary');

const LOG_TABLE_LIMIT = 500;

const browserLocales = navigator.languages?.length ? navigator.languages : [navigator.language];
// A landing page links here with ?lang=<its language>: on a first visit that
// language goes ahead of the browser's for the menus and the practice text.
// Anything the learner already picked still wins, and the keyboard layout is
// still guessed from the browser (a Swiss reader of the German page keeps Swiss QWERTZ).
const linkLanguage = new URLSearchParams(location.search).get('lang');
const locales = linkLanguage ? [linkLanguage, ...browserLocales] : browserLocales;
const signInLink = new URLSearchParams(location.search).has('signin');
if (linkLanguage || signInLink) {
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  url.searchParams.delete('signin');
  history.replaceState(history.state, '', url);
}

// Interface language: the learner's pick, else the browser's language if we have it, else English.
const savedUiLanguage = loadUiLanguageSetting();
// Waits for the interface language before anything is drawn; English if it cannot be loaded.
await setUiLanguage(isUiLanguage(savedUiLanguage) ? savedUiLanguage : guessUiLanguage(locales))
  .catch((err) => console.error('Failed to load interface language', err));
document.documentElement.lang = uiLanguage();
applyTranslations();
// Until a key is pressed or the browser reports the layout, guess from the browser language.
let layoutSetting: LayoutSetting = loadLayoutSetting() ?? { layout: guessFromLocale(browserLocales), source: 'guessed' };

// The picked language; on a first visit the browser language, but a browser
// that already practised before the picker existed keeps English.
const savedLanguage = loadLanguageSetting();
const startLanguage = savedLanguage && availableLanguages().some((c) => c.language === savedLanguage)
  ? savedLanguage
  : hasAnyCurriculum() ? DEFAULT_LANGUAGE : guessLanguage(locales);
const context: PracticeContext = { language: startLanguage, layout: layoutSetting.layout };

// Replaced by the first drill once the keystroke log is open.
let session = new TypingSession('', context);
let store: KeystrokeStore;

// Keyboard profiles (keyboards.ts): off unless turned on in Settings; then
// each keystroke records the keyboard picked in the top-bar menu, and the
// Progress page compares keyboards. Drills and progress stay the learner's,
// across all keyboards.
let keyboards = loadKeyboards();
let keyboardSettings = loadKeyboardSettings();
/** The keyboard in use, or null while profiles are off. */
const currentKeyboard = () => activeKeyboard(keyboardSettings, keyboards);
/** Marks a keystroke with the keyboard it is typed on; the main keyboard's stay unmarked, like those from before profiles. */
function onKeyboard(event: KeystrokeEvent): KeystrokeEvent {
  const kb = currentKeyboard();
  if (kb !== null && kb !== MAIN_KEYBOARD) event.keyboard = kb;
  return event;
}

// The row of every key, unlocked or not; the learning-path panel covers the same ground, so it is optional.
const keysToggle = $<HTMLInputElement>('keys-toggle');
keysToggle.checked = loadShowKeysSetting();
$('drill-keys').hidden = !keysToggle.checked;
keysToggle.addEventListener('change', () => {
  $('drill-keys').hidden = !keysToggle.checked;
  saveShowKeysSetting(keysToggle.checked);
  inputEl.focus();
});

// On-screen keyboard showing the next key and which finger types it.
const fingerGuide = new FingerGuide($('finger-guide'));
const fingerGuideToggle = $<HTMLInputElement>('finger-guide-toggle');
fingerGuide.setLayout(context.layout);
fingerGuideToggle.checked = loadFingerGuideSetting();
fingerGuide.hidden = !fingerGuideToggle.checked;
fingerGuideToggle.addEventListener('change', () => {
  fingerGuide.hidden = !fingerGuideToggle.checked;
  saveFingerGuideSetting(fingerGuideToggle.checked);
  inputEl.focus();
});

// Faded guidance: for keys that already meet the unlock bar the guide stays
// dim, so the learner recalls the finger instead of reading it, and lights
// up only after a slip or a pause on the current character.
const guideFadeToggle = $<HTMLInputElement>('guide-fade-toggle');
guideFadeToggle.checked = loadGuideFadeSetting();
guideFadeToggle.addEventListener('change', () => {
  saveGuideFadeSetting(guideFadeToggle.checked);
  renderText();
  inputEl.focus();
});
/** Keys that meet the unlock bar, refreshed at the start of each drill. */
let knownKeys = new Set<string>();
/** Position of the latest wrong keystroke, so the guide lights up until it is fixed. */
let slipAt = -1;
let hesitationTimer: ReturnType<typeof setTimeout> | undefined;

function updateFingerGuide(): void {
  clearTimeout(hesitationTimer);
  const ch = session.done ? undefined : [...session.text][session.position];
  const revealed = ch === undefined || !guideFadeToggle.checked || slipAt === session.position ||
    !knownKeys.has(ch.toLowerCase());
  fingerGuide.show(ch, revealed);
  if (!revealed) {
    // A pause of a few typical keystrokes (at least a second) counts as being stuck.
    const wait = Math.max(1000, 3 * (model?.baseline.latencyMs ?? 0));
    hesitationTimer = setTimeout(() => fingerGuide.reveal(), wait);
  }
}

// Offensive-word filter for drills; a new drill starts so the change shows at once.
const wordFilterToggle = $<HTMLInputElement>('word-filter-toggle');
wordFilterToggle.checked = loadWordFilterSetting();
setWordFilterEnabled(wordFilterToggle.checked);
wordFilterToggle.addEventListener('change', () => {
  setWordFilterEnabled(wordFilterToggle.checked);
  saveWordFilterSetting(wordFilterToggle.checked);
  if (!finishing) startDrill('core').catch((err) => console.error('Failed to start drill', err));
  inputEl.focus();
});

/** The text's letter spans, one per code point (words are wrapped in `.word` boxes, see renderText). */
let charEls: HTMLElement[] = [];

function renderText(): void {
  const frag = document.createDocumentFragment();
  charEls = [];
  // Each word sits in its own box, so a line can only break at a space. Firefox otherwise breaks a word
  // at the cursor (its out-of-flow ::before), and the word jumps along the line ends as it is typed.
  let word: HTMLElement | null = null;
  // The drill's single-key targets are underlined until typed.
  const focusKeys = new Set(drill?.targets.filter((k) => [...k].length === 1) ?? []);
  // Spread by code point so positions line up with TypingSession.position.
  [...session.text].forEach((ch, i) => {
    const span = document.createElement('span');
    span.textContent = ch;
    const cls: string[] = [];
    if (i < session.position) cls.push('typed');
    else if (i === session.position) cls.push('current');
    // A wrong key holds the position, so the slip stays marked until it is fixed.
    if (i === session.position && slipAt === i) cls.push('error');
    if (i > session.position && focusKeys.has(ch.toLowerCase())) cls.push('focus');
    if (ch === ' ') cls.push('sp');
    span.className = cls.join(' ');
    charEls.push(span);
    if (ch === ' ' || ch === '\n') {
      word = null;
      frag.append(span);
      return;
    }
    if (!word) {
      word = document.createElement('span');
      word.className = 'word';
      frag.append(word);
    }
    word.append(span);
  });
  textEl.replaceChildren(frag);
  const fresh = centredText !== session.text;
  if (fresh) centreText();
  scrollText(fresh);
  updateFingerGuide();
}

/**
 * Lines stay left-aligned, but the block shifts so the longest line sits in
 * the middle; otherwise the empty space after short lines makes it look off-centre.
 */
let centredText = '';
function centreText(): void {
  centredText = session.text;
  textEl.style.transform = '';
  const box = textEl.getBoundingClientRect();
  let left = Infinity;
  let right = -Infinity;
  for (const span of textEl.querySelectorAll('.word')) {
    const r = span.getBoundingClientRect();
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
  }
  if (!Number.isFinite(left) || box.width === 0) return;
  const shift = (box.right - right - (left - box.left)) / 2;
  if (shift > 1) textEl.style.transform = `translateX(${shift.toFixed(1)}px)`;
}
new ResizeObserver(() => { centreText(); scrollText(true); }).observe(textEl.parentElement ?? textEl);

/**
 * The text box shows a fixed number of lines (see .text-wrap in style.css), so
 * a long drill never pushes the keyboard down. As the learner types, the text
 * slides up a line at a time, keeping the line before the current one in view.
 * The hidden input is pinned to the screen next to the current letter. Browsers
 * scroll a focused field into view as it is typed into (phones even try to
 * centre it), so parked anywhere on the page it would drag a learner who
 * scrolled down to the keyboard back up; a fixed field is always in view.
 */
function scrollText(instant: boolean): void {
  const wrap = textEl.parentElement;
  const first = charEls[0] as HTMLElement | undefined;
  const last = charEls[charEls.length - 1] as HTMLElement | undefined;
  const cur = textEl.querySelector<HTMLElement>('.current') ?? last;
  const style = getComputedStyle(textEl);
  const lh = parseFloat(style.lineHeight);
  let offset = 0;
  if (wrap && first && last && cur && lh > 0) {
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const shown = Math.max(1, Math.floor((wrap.clientHeight - pad) / lh));
    const lines = Math.round((last.offsetTop - first.offsetTop) / lh) + 1;
    const line = Math.round((cur.offsetTop - first.offsetTop) / lh);
    offset = Math.max(0, Math.min(line - 1, lines - shown)) * lh;
    const box = wrap.getBoundingClientRect();
    const top = box.top + cur.offsetTop - offset;
    inputEl.style.top = `${Math.min(Math.max(top, 0), window.innerHeight - lh).toFixed(0)}px`;
    inputEl.style.left = `${(box.left + cur.offsetLeft).toFixed(0)}px`;
  }
  if (instant) textEl.style.transition = 'none';
  textEl.style.translate = offset ? `0 ${(-offset).toFixed(1)}px` : '';
  if (instant) {
    void textEl.offsetWidth; // apply the jump before turning the slide back on
    textEl.style.transition = '';
  }
}

/** Live speed and accuracy for the coach bar's speed chip. */
function nowData(): CoachData['now'] {
  const started = drillEvents.length > 0;
  // In accuracy recovery the live speed is hidden so the learner is not tempted to chase it.
  const recovery = curriculum?.recovery ?? false;
  return {
    wpm: started && !recovery ? Math.round(session.wpm()) : null,
    accuracy: started ? session.accuracy() : null,
    usualWpm: model && model.baseline.attempts > 0 ? Math.round(model.baseline.wpm) : null,
    recovery,
    level: curriculum
      ? t('now.level', { tier: curriculum.tier, wpm: tierWpm(curriculum.tier), pace: Math.round(drill?.paceWpm ?? curriculum.paceWpm) })
      : '',
    weakest: model ? weakest(model.keys, 10, 5).map((k) => ({ label: keyCap(k.item), errorRate: k.errorRate })) : [],
  };
}

function renderStats(): void {
  // Once the drill is done, finishDrill writes the summary.
  practiceView.classList.toggle('is-typing', drillEvents.length > 0 && !session.done);
  if (session.done) return;
  coach.updateNow(nowData());
  if (targetBlock) renderTargetLive(drillGateEl, targetLive(targetBlock));
}

function flashError(): void {
  const cur = textEl.querySelector('.current');
  cur?.classList.remove('error');
  void (cur as HTMLElement | null)?.offsetWidth; // restart animation
  cur?.classList.add('error');
}


// Typing goes into a hidden textarea and is read from its `input` events
// rather than from `keydown`. That way the OS keyboard layout does the work:
// AltGr characters (ą, ż), dead-key compositions (é, ü), Mac Option
// characters and mobile keyboards all arrive as the text they produce.
// `keydown` is only used to remember which physical key was pressed last.
let lastCode: string | null = null;

inputEl.addEventListener('keydown', (e) => {
  // Esc skips the drill, unless it is closing a bubble, menu or the settings first.
  if (e.key === 'Escape' && !coach.isOpen && menus.every((m) => m.menu.hidden) && drawer.hidden) {
    if (!session.done && !finishing) startDrill(targetBlock ? 'target' : 'core').catch((err) => console.error('Failed to start drill', err));
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    if (session.done && !finishing && drill && breakEndsAt === null) {
      startDrill().catch((err) => console.error('Failed to start drill', err));
    }
    return;
  }
  // A dead key only starts a composition; the key that completes it is the one logged.
  if (e.key !== 'Dead') lastCode = e.code || null;
  observer.observe(e);
});

function handleChar(ch: string): void {
  const pressed = session.press(ch, Date.now(), lastCode);
  if (!pressed) return;
  const event = onKeyboard(pressed);
  drillEvents.push(event);
  pendingWrites.push(store.add(event).catch((err) => console.error('Failed to log keystroke', err)));
  if (!event.correct) {
    slipAt = event.position;
    flashError();
  }
}

function flushInput(): void {
  const typed = inputEl.value;
  inputEl.value = '';
  if (!typed) return;
  coach.close(false);
  for (const ch of typed.normalize('NFC')) handleChar(ch);
  lastCode = null;
  renderText();
  renderStats();
  checkObservedLayout();
  if (session.done && !finishing) finishDrill().catch((err) => console.error('Failed to finish drill', err));
}

inputEl.addEventListener('input', (e) => {
  // Mid-composition (dead key pressed, letter not yet typed): wait for the result.
  if ((e as InputEvent).isComposing) return;
  flushInput();
});
inputEl.addEventListener('compositionend', flushInput);
// Pasted or dropped text would be logged as keystrokes, so refuse it.
inputEl.addEventListener('paste', (e) => e.preventDefault());
inputEl.addEventListener('drop', (e) => e.preventDefault());
// Before the first key (or after clicking away) the text is dimmed under a "click or press any key" pill.
const startPill = $('start-pill');
inputEl.addEventListener('focus', () => { textEl.classList.add('focused'); startPill.hidden = true; });
inputEl.addEventListener('blur', () => { textEl.classList.remove('focused'); startPill.hidden = false; });
// Listened on the wrapper: a click on the text blurs the field, the pill shows
// up under the pointer, and the click then lands on the wrapper, not the text.
// No focus scroll here or below: the page stays wherever the learner put it.
textEl.parentElement?.addEventListener('click', () => inputEl.focus({ preventScroll: true }));
// Any printable key starts typing: focusing the field here lets the same key land in it.
document.addEventListener('keydown', (e) => {
  if (document.activeElement !== document.body || e.ctrlKey || e.metaKey || e.altKey || [...e.key].length !== 1) return;
  if (practiceView.hidden || session.done || coach.isOpen || !drawer.hidden || menus.some((m) => !m.menu.hidden)) return;
  inputEl.focus({ preventScroll: true });
});

$('new-text').addEventListener('click', () => {
  if (!finishing) startDrill(targetBlock ? 'target' : 'core').catch((err) => console.error('Failed to start drill', err));
});

// --- Drills ---
//
// Each drill is written by the adaptive generator (drill.ts) from the
// weakness model. When it is typed, the model is rebuilt and the curriculum
// rules decide on unlocks, tier and pace; the summary shows what changed.

const drillKeysEl = $('drill-keys');
const drillCueEl = $('drill-cue');
const drillFocusEl = $('drill-focus');
const drillGateEl = $('drill-gate');
const resultEl = $('result');
const practiceView = $('practice-view');

let curriculum: CurriculumState | null = null;
let model: WeaknessModel | null = null;
let drill: Drill | null = null;
let drillEvents: KeystrokeEvent[] = [];
let pendingWrites: Promise<unknown>[] = [];
/** Set while a finished drill is being scored, so Enter and Skip wait for it. */
let finishing = false;
/** When the last drill was finished; null until one is, so the first drill of a visit opens a session. */
let lastDrillAt: number | null = null;
/** Redraws the results card on screen; null while there is none. */
let redrawResult: (() => void) | null = null;

const corpus = () => getCorpus(context.language);

/** The key's label on the user's layout (from layouts.ts): letters as key caps, capitals as ⇧X, marks and digits as themselves. */
function keyCap(ch: string): string {
  if (ch === ' ') return '␣';
  if (ch === CAPITALS) return '⇧Aa';
  if ([...ch].length > 1) return [...ch].join(' ');
  return charLabel(context.layout, ch);
}

/** The unlock message for a step: a letter, capitals, a mark or a digit. */
function unlockMessage(step: string): string {
  if (step === CAPITALS) return t('unlock.capitals');
  const shift = needsShift(step, context.layout);
  const what = /^\p{L}$/u.test(step) ? 'letter' : /^\p{Nd}$/u.test(step) ? 'digit' : 'mark';
  return t(`unlock.${what}${shift ? 'Shift' : ''}`, { key: keyCap(step) });
}

const showItem = (item: string) => [...item].map((c) => (c === ' ' ? '␣' : c)).join('');

/** The curriculum for the current language and layout, created (with placement from history) on first use. */
async function currentCurriculum(): Promise<CurriculumState> {
  if (curriculum && curriculum.language === context.language && curriculum.layout === context.layout) return curriculum;
  curriculum = loadCurriculum(context);
  if (!curriculum) {
    curriculum = initialCurriculum(corpus(), context, await loadWeaknessModel(store, context));
    saveCurriculum(curriculum);
  }
  return curriculum;
}

async function buildModel(state: CurriculumState): Promise<WeaknessModel> {
  return loadWeaknessModel(store, context, modelOptions(state, corpus()));
}

function renderDrillBar(): void {
  if (!curriculum) return;
  const unlocked = new Set(curriculum.unlocked);
  const mastered = masteredSteps();
  const frag = document.createDocumentFragment();
  for (const ch of unlockSteps(corpus(), context.layout)) {
    const span = document.createElement('span');
    span.textContent = keyCap(ch);
    const star = unlocked.has(ch) && mastered.has(ch) && ch !== curriculum.focusKey;
    span.className = 'key' + (unlocked.has(ch) ? '' : ' locked') + (ch === curriculum.focusKey ? ' focus' : '') + (star ? ' mastered' : '');
    span.title = t(ch === curriculum.focusKey ? 'keys.focus' : star ? 'keys.mastered' : unlocked.has(ch) ? 'keys.unlocked' : 'keys.locked');
    frag.append(span);
  }
  drillKeysEl.replaceChildren(frag);
  fingerGuide.setUnlocked(unlocked);
  drillCueEl.hidden = !curriculum.recovery;
  renderCoach();
}

// --- Coach bar ---
//
// Read-only view of the curriculum and the session: which stage of unlocks
// you are in and what the next unlock waits on, where this drill sits in the
// round, live speed, and the break check. Each chip opens its own details.

const stageName = (id: StageId) => t(`stage.${id}`);
/** A drill in the round; core drills are numbered ("Drill 2"). */
interface RoundStep { kind: Drill['kind']; n: number }
const stepName = (step: RoundStep) =>
  step.kind === 'target' ? t('target.drillName', { n: step.n, total: DEFAULT_DRILL_PARAMS.targetDrills })
  : step.kind === 'core' && step.n > 0 ? t('plan.coreN', { n: step.n }) : t(`plan.${step.kind}`);
/** Whether this session opened with a warm-up, so the round shows it. */
let warmedUp = false;
/** The drill in the round that is being typed, or that Enter starts once it is done. */
let roundStep: RoundStep | null = null;

const coach = new CoachBar(
  document.querySelector<HTMLElement>('.coach-bar')!,
  $('coach-pop'),
  (section) => showView('progress', section),
  () => inputEl.focus(),
  () => openExtrasTest(),
  (anchor) => openTargetPicker(anchor),
);
/** The last path summary the coach showed; the Progress page repeats it in its path card. */
let coachPath: CoachData['path'] | null = null;
/** What the next unlock waits on, as last shown above the text; the result card repeats it. */
let gate: GateData | null = null;

function gateData(path: PathSummary): GateData | null {
  if (path.next === null || !model) return null;
  const of = (reason: PathSummary['gaps'][number]['reason']) => path.gaps.filter((g) => g.reason === reason);
  return {
    next: path.next === CAPITALS ? stageName('capitals') : keyCap(path.next),
    maxError: Math.max(DEFAULT_DRILL_PARAMS.unlockMaxErrorRate, ...of('errors').map((g) => g.maxErrorRate)),
    errors: of('errors').map((g) => ({ label: keyCap(g.step), errorRate: g.errorRate })),
    slow: of('slow').map((g) => ({ label: keyCap(g.step), ms: g.latencyMs, targetMs: g.targetMs })),
    few: of('few').map((g) => keyCap(g.step)),
  };
}

/** Keys typed wrong on the first try in a drill, most often first. */
function drillMisses(events: readonly KeystrokeEvent[]): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const a of firstAttempts(events)) if (a.error) counts.set(a.expected, (counts.get(a.expected) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([ch, count]) => ({ label: keyCap(ch), count }));
}

function renderCoach(): void {
  if (!curriculum || !drill) return;
  const path = learningPath(curriculum, corpus(), model);

  // What the next unlock waits on.
  let nextTip: string;
  if (path.next === null) {
    nextTip = t('path.allUnlocked', { next: curriculum.tier + 1, wpm: tierWpm(curriculum.tier + 1), acc: pct(0.96) });
  } else {
    const bar = {
      err: pctBar(DEFAULT_DRILL_PARAMS.unlockMaxErrorRate),
      ms: Math.round(unlockTargetMs(curriculum.tier)),
      ready: path.ready,
      unlocked: path.unlocked,
    };
    nextTip = path.next === CAPITALS ? t('path.nextCapitals', bar) : t('path.nextKey', { ...bar, key: keyCap(path.next) });
    if (path.blocking.length > 0) {
      nextTip += ' ' + t('path.blocking', {
        keys: path.blocking.slice(0, 8).map(keyCap).join(' ') + (path.blocking.length > 8 ? ' …' : ''),
      });
    }
  }
  const current = path.stages.find((st) => st.state === 'current') ?? path.stages[path.stages.length - 1];
  gate = gateData(path);
  const canTarget = path.letters > 0 && model !== null;
  if (targetBlock) renderTargetLive(drillGateEl, targetLive(targetBlock));
  else renderGateLine(drillGateEl, gate, canTarget && path.blocking.length > 0 ? (b) => openTargetPicker(b) : undefined);
  renderTargetMode();

  // Once a drill is done, the round shows the one Enter starts next; targeted practice sits outside the round.
  const shownKind = drill.kind === 'target' ? 'core' : drill.kind;
  const kind = session.done ? nextKind(curriculum, shownKind, { sentences: path.sentencesOpen }) : shownKind;
  const plan = sessionPlan(curriculum, kind, { warmedUp, sentencesOpen: path.sentencesOpen });
  const focus = curriculum.focusKey === null ? t('round.newestKey') : keyCap(curriculum.focusKey);
  const about = t(`round.about.${kind}`, { focus });
  let core = 0;
  const rounds = plan.map((step) => ({ kind: step.kind, n: step.kind === 'core' ? ++core : 0 }));
  const steps = plan.map((step, i) => ({ name: stepName(rounds[i]), state: step.state }));
  const at = Math.max(0, plan.findIndex((step) => step.state === 'current'));
  roundStep = targetBlock ? { kind: 'target', n: Math.min(targetBlock.done + 1, targetBlock.total) } : rounds[at];
  const currentStep = steps[at];
  const sentenceNote = plan.some((step) => step.kind === 'sentence' && step.state === 'locked')
    ? ' ' + t('round.sentencesLocked', { need: path.sentenceLetters, have: path.letters }) : '';

  coachPath = {
    stage: stageName(current.id),
    done: current.done,
    total: current.total,
    next: path.next === null ? null : keyCap(path.next),
    stages: path.stages.map((st) => ({ name: stageName(st.id), done: st.done, total: st.total, state: st.state })),
    about: nextTip,
    test: extrasLabel(),
    target: canTarget && !targetBlock ? t('target.pathButton') : null,
  };
  // Name the drill's target keys above the text; a finished drill's next targets are not known yet.
  const leans = session.done || kind === 'warmup' || kind === 'sentence' || targetBlock
    ? [] : drill.targets.filter((k) => [...k].length === 1).slice(0, 3);
  // Hidden but kept in the layout, so the text below does not jump between drills.
  drillFocusEl.classList.toggle('is-empty', leans.length === 0);
  const keysEl = document.createElement('span');
  keysEl.className = 'focus-keys';
  for (const k of leans) keysEl.append(Object.assign(document.createElement('kbd'), { textContent: keyCap(k) }));
  drillFocusEl.replaceChildren(...tNodes('practice.leansOn', { keys: keysEl }));
  if (targetBlock) {
    const keys = document.createElement('span');
    keys.className = 'focus-keys';
    for (const l of targetBlock.letters) keys.append(Object.assign(document.createElement('kbd'), { textContent: l.label }));
    drillFocusEl.classList.remove('is-empty');
    drillFocusEl.replaceChildren(...tNodes(targetBlock.setup.goal === 'speed' ? 'target.speedLine' : 'target.focusLine', { keys }));
  }
  coach.update({
    path: coachPath,
    round: {
      steps,
      current: session.done ? t('round.next', { name: currentStep.name }) : currentStep.name,
      about: (session.done ? t('round.upNext') + ' ' : '') + about + sentenceNote,
      // Targets of the drill being typed; a finished drill's next targets are not known yet.
      focus: session.done || kind === 'warmup' || kind === 'sentence'
        ? [] : drill.targets.slice(0, 6).map((t) => ([...t].length === 1 ? keyCap(t) : showItem(t))),
    },
    now: nowData(),
    fresh: {
      enabled: breakToggle.checked,
      minutes: fatigue.practiceMinutes(),
      due: !breakCard.hidden,
      longMinutes: DEFAULT_FATIGUE_PARAMS.longStretchMinutes,
    },
  });
}

/** Starts a drill of the given kind, or of the kind that comes next in the session. */
async function startDrill(kind?: Drill['kind']): Promise<void> {
  const state = await currentCurriculum();
  const newSession = isNewSession(lastDrillAt, Date.now());
  if (newSession) {
    warmedUp = false;
    offeredTarget = false;
  }
  // Another kind, another language or layout, or going on from its summary ends a targeted-practice block.
  if (targetBlock && (targetBlock.done >= targetBlock.total || (kind !== undefined && kind !== 'target') || targetBlock.language !== context.language || targetBlock.layout !== context.layout)) {
    targetBlock = null;
  }
  if (kind === 'target' && !targetBlock) kind = undefined;
  if (targetBlock) kind = 'target';
  const lastKind = drill?.kind === 'target' ? 'core' : drill?.kind ?? null;
  kind ??= nextKind(state, lastKind, { newSession, sentences: sentencesReady(state, corpus()) });
  if (kind === 'warmup') warmedUp = true;
  slowOnPurpose = state.recovery || (kind === 'target' && targetBlock?.setup.goal !== 'speed');
  hideBreakCard();
  model = await buildModel(state);
  knownKeys = new Set(model.keys.filter((k) => meetsBar(k, state)).map((k) => k.item));
  slipAt = -1;
  drill = targetBlock
    ? targetDrill(
      model, state, corpus(), targetBlock.letters.map((l) => l.step), Date.now() >>> 0,
      { ...DEFAULT_DRILL_PARAMS, targetMaxLetters: Math.max(DEFAULT_DRILL_PARAMS.targetMaxLetters, targetBlock.letters.length) },
      { pseudo: targetBlock.setup.text === 'pseudo' },
    )
    : nextDrill(model, state, corpus(), kind, Date.now() >>> 0);
  session = new TypingSession(drill.text, context);
  drillEvents = [];
  pendingWrites = [];
  resultEl.hidden = true;
  accountNudge.hidden = true;
  redrawResult = null;
  practiceView.classList.remove('showing-result');
  renderDrillBar();
  renderText();
  renderStats();
  // Not while the account panel is open, e.g. right after setup ended with "Create account".
  if ($('account-pop').hidden) inputEl.focus();
}

function describeChange(c: CurriculumChange): string {
  switch (c.type) {
    case 'unlock': return unlockMessage(c.key);
    case 'focus-met': return t('change.focusMet', { key: keyCap(c.key) });
    case 'stuck': return t('change.stuck', { key: keyCap(c.key) });
    case 'tier': return t('change.tier', { tier: c.tier, wpm: tierWpm(c.tier) });
    case 'tier-down': return t('change.tierDown', { tier: c.tier, wpm: tierWpm(c.tier) });
    case 'recovery': return c.on ? t('change.recoveryOn', { acc: pct(0.92) }) : t('change.recoveryOff');
  }
}

function changeTone(c: CurriculumChange): Tone {
  switch (c.type) {
    case 'unlock': case 'tier': return 'win';
    case 'focus-met': return 'good';
    case 'stuck': case 'tier-down': return 'info';
    case 'recovery': return c.on ? 'warn' : 'good';
  }
}

const itemLabel = (it: ItemChange) => (it.kind === 'key' ? keyCap(it.item) : showItem(it.item));

// --- Milestones: goal reached, personal best, key mastered ---
//
// Feedback about the learner's own progress, added to the drill summary.
// No points: each line says what was achieved (see goals.ts).

interface Milestone { tone: Tone; text: () => string }

/** Steps that meet the unlock bar in `m`. */
const knownSteps = (m: WeaknessModel, state: CurriculumState) => {
  const blocking = new Set(blockingKeys(m, state));
  return state.unlocked.filter((k) => !blocking.has(k));
};

function masteredSteps(): Set<string> {
  return loadMastered(context.language, context.layout) ?? new Set();
}

async function milestones(
  before: WeaknessModel | null, after: WeaknessModel, state: CurriculumState, changes: CurriculumChange[], sessionId: string | undefined,
): Promise<Milestone[]> {
  const out: Milestone[] = [];
  try {
    const now = Date.now();
    // The weekly goal counts every language; only this week's typing is needed to see it reached.
    const week = sessionSummaries(await store.since(startOfWeek(now)));
    const g = goalNews(dailyActiveMs(week.filter((x) => x.sessionId !== sessionId)), dailyActiveMs(week), goal, now);
    if (g.weekMet) {
      const streak = goalStreak(dailyActiveMs(sessionSummaries(await store.all())), goal, now).current;
      out.push({ tone: 'win', text: () => t('goal.weekDone', { days: goal.days }) + ' ' + t('goal.streak', { n: streak }) });
    } else if (g.dayMet) {
      const st = goalStreak(dailyActiveMs(week), goal, now);
      out.push({ tone: 'good', text: () => t('goal.dayDone', { min: goal.minutes, n: st.daysThisWeek, goal: goal.days }) });
    }

    if (sessionId) {
      const best = newBest(sessionSummaries(await store.forLanguage(context.language, context.layout)), sessionId);
      if (best) {
        out.push({ tone: 'win', text: () => t('best.new', { wpm: Math.round(best.wpm), previous: Math.round(best.previous) }) });
      }
    }

    // Keys meeting the bar for the first time. The first check only records (see newlyMastered).
    let stored = loadMastered(context.language, context.layout);
    if (!stored && before) stored = newlyMastered(knownSteps(before, state), null).all;
    const { added, all } = newlyMastered(knownSteps(after, state), stored);
    saveMastered(context.language, context.layout, all);
    // The focus key already gets its own line.
    const focusMet = new Set(changes.flatMap((c) => (c.type === 'focus-met' ? [c.key] : [])));
    const shown = added.filter((k) => !focusMet.has(k));
    if (shown.length) {
      const keys = shown.slice(0, 8).map(keyCap).join(' ') + (shown.length > 8 ? ` +${shown.length - 8}` : '');
      out.push({ tone: 'win', text: () => t('milestone.mastered', { n: shown.length, keys }) });
    }
  } catch (err) {
    console.error('Failed to check milestones', err);
  }
  return out;
}

async function finishDrill(): Promise<void> {
  if (!drill || !curriculum) return;
  finishing = true;
  try {
    await Promise.all(pendingWrites);
    lastDrillAt = Date.now();
    hideFreshStart();
    const result = drillResult(drillEvents);
    const finished = drill;
    const typed: RoundStep = roundStep ?? { kind: finished.kind, n: 0 };
    const errors = session.errors;
    const recovery = curriculum.recovery;
    const misses = drillMisses(drillEvents);
    /** Whether the curriculum moved on with this drill, so the unlock line fits it. */
    let counted = false;
    /** Targeted practice, when the learner has been stuck long enough to suggest it. */
    let offer: TargetOffer | null = null;
    // Kept so a switch of interface language can redraw the card in the new language.
    const show = (
      changes: CurriculumChange[], improved: ItemChange[], slipped: ItemChange[], next: RoundStep | null, extra: Milestone[] = [],
    ) => {
      redrawResult = () => renderResult(resultEl, {
        drillName: stepName(typed), wpm: result.wpm, accuracy: result.accuracy, errors, paceWpm: finished.paceWpm,
        recovery, news: [
          ...changes.map((c) => ({ tone: changeTone(c), text: describeChange(c) })),
          ...extra.map((m) => ({ tone: m.tone, text: m.text() })),
        ],
        improved: improved.map(itemLabel), slipped: slipped.map(itemLabel), next: next && stepName(next),
        nextKey: next?.kind === 'focus' && curriculum?.focusKey ? keyCap(curriculum.focusKey) : null,
        misses, gate: counted ? gate : null, maxError: DEFAULT_DRILL_PARAMS.unlockMaxErrorRate,
        // Only once the curriculum took this drill in, so the keys match what the next drill leans on.
        hotNext: counted && curriculum ? activeHotKeys(curriculum).filter((h) => h.heat >= 0.5).map((h) => keyCap(h.key)) : [],
        offer,
      }, () => {
        if (!finishing && breakEndsAt === null) startDrill().catch((err) => console.error('Failed to start drill', err));
      });
      redrawResult();
      practiceView.classList.add('showing-result');
    };
    // A layout switch mid-drill moved these keystrokes to another curriculum; just start fresh.
    if (curriculum.layout !== context.layout || curriculum.language !== context.language) {
      show([], [], [], null);
      return;
    }

    const before = model;
    if (before) {
      fatigue.addDrill(drillEvents, before, finished.kind, slowOnPurpose);
      const signal = fatigue.check();
      if (signal && breakToggle.checked) showBreakCard(signal);
    }
    const after = await buildModel(curriculum);
    const { state, changes } = afterDrill(after, curriculum, corpus(), finished, result);
    curriculum = state;
    saveCurriculum(state);
    model = after;

    if (targetBlock && finished.kind === 'target') {
      targetBlock.done++;
      targetBlock.events.push(...drillEvents);
      const unlock = changes.find((c) => c.type === 'unlock');
      if (unlock) targetBlock.unlocked = unlock.key;
      if (targetBlock.done >= targetBlock.total) {
        renderDrillBar();
        showTargetSummary();
        account.push().catch((err) => console.error('Sync failed', err));
        return;
      }
    }

    const { improved, slipped } = before ? drillFeedback(before, after, finished) : { improved: [], slipped: [] };
    const extra = await milestones(before, after, state, changes, drillEvents[0]?.sessionId);
    renderDrillBar();
    counted = true;
    if (finished.kind === 'core') offer = targetOffer(state, () => { offer = null; });
    show(changes, improved, slipped, roundStep, extra);
    account.push().catch((err) => console.error('Sync failed', err));
    if (account.inBuddyGroup) buddyDeps.stats().then((st) => account.publishBuddyStats(st)).catch((err) => console.error('Failed to update buddies', err));
    if (methodPending()) showMethod();
    else maybeNudge(state.coreDrills);
  } finally {
    finishing = false;
  }
}

// --- Targeted practice ("Gezielt üben") ---
//
// A short block of drills on only a few weak letters, by default the ones
// holding up the next unlock. Started from the icon in the "Until T" line,
// the path bubble, or the suggestion on the result card after
// `targetSuggestDrills` core drills without an unlock. Its keystrokes count
// like any others, so the next step can unlock during the block. At the end,
// each letter before and after, then back to the usual drills.

interface TargetBlock {
  letters: TargetLetter[];
  /** The fingers picked, or null when letters were picked. */
  fingers: FingerId[] | null;
  setup: TargetSetup;
  language: string;
  layout: string;
  done: number;
  total: number;
  startedAt: number;
  /** The block's keystrokes so far, finished drills only. */
  events: KeystrokeEvent[];
  /** A step unlocked during the block. */
  unlocked: string | null;
}

let targetBlock: TargetBlock | null = null;
/** The suggestion shows at most once per session. */
let offeredTarget = false;

const targetBar = $('target-bar');
const coachBarEl = document.querySelector<HTMLElement>('.coach-bar')!;
const targetPicker = new TargetPicker($('target-pop'), (start) => startTarget(start), () => inputEl.focus());
/** Most fingers in one block: more and each key comes up too rarely to change. */
const MAX_TARGET_FINGERS = 4;

/** Every unlocked letter as the picker shows it, weakest first. */
function targetLetters(): TargetLetter[] {
  if (!model || !curriculum) return [];
  return weakLetters(model, curriculum).map((w) => ({
    step: w.step, label: keyCap(w.step), reason: w.reason, errorRate: w.errorRate, latencyMs: w.latencyMs,
    targetMs: w.targetMs, maxErrorRate: w.maxErrorRate, blocking: w.blocking,
  }));
}

const targetMinutes = (drills: number = loadTargetSetup().drills) => Math.max(1, Math.round((drills * DEFAULT_DRILL_PARAMS.targetSeconds) / 60));

/**
 * Opens the picker. Fingers come first when the letters holding up the next
 * unlock gather on one finger; `fingers` opens it on those fingers.
 */
function openTargetPicker(anchor: HTMLElement | null, fingers?: FingerId[]): void {
  if (!curriculum) return;
  const letters = targetLetters();
  if (letters.length === 0) return;
  const byFinger = targetFingers(letters, context.layout);
  const next = unlockSteps(corpus(), context.layout).find((k) => !curriculum!.unlocked.includes(k));
  const fingerChoice: FingerChoice = fingers ?? defaultFingerChoice(byFinger);
  targetPicker.open({
    letters,
    fingers: byFinger,
    next: next === undefined ? null : next === CAPITALS ? stageName('capitals') : keyCap(next),
    mode: fingers || clusteredFinger(byFinger) ? 'fingers' : 'letters',
    choice: defaultChoice(letters),
    fingerChoice,
    maxLetters: DEFAULT_DRILL_PARAMS.targetMaxLetters,
    maxFingers: MAX_TARGET_FINGERS,
    setup: loadTargetSetup(),
    drillSeconds: DEFAULT_DRILL_PARAMS.targetSeconds,
  }, anchor);
}

function startTarget({ letters, fingers = null, setup = loadTargetSetup() }: Partial<TargetStart> & Pick<TargetStart, 'letters'>): void {
  if (!curriculum || letters.length === 0 || finishing) return;
  // Doing a block counts as taking up the suggestion: it waits another round of drills.
  curriculum = snoozeTarget(curriculum);
  saveCurriculum(curriculum);
  targetBlock = {
    // Going for speed, each letter is measured by its time per key.
    letters: setup.goal === 'speed' ? letters.map((l) => ({ ...l, reason: 'slow' as const })) : letters,
    fingers, setup, language: context.language, layout: context.layout,
    done: 0, total: setup.drills, startedAt: Date.now(), events: [], unlocked: null,
  };
  startDrill('target').catch((err) => console.error('Failed to start drill', err));
}

/** Ends the block: with drills done, its summary; otherwise straight back to the usual drills. */
function endTarget(): void {
  if (!targetBlock || finishing) return;
  if (targetBlock.done > 0) {
    showTargetSummary();
    return;
  }
  targetBlock = null;
  startDrill().catch((err) => console.error('Failed to start drill', err));
}

/** The coach bar, or the block's own bar while a block runs. */
function renderTargetMode(): void {
  coachBarEl.hidden = targetBlock !== null;
  if (!targetBlock) {
    targetBar.hidden = true;
    fingerGuide.setTargets(null);
    return;
  }
  const finished = targetBlock.done >= targetBlock.total;
  // The keyboard dims every key but the ones the block drills.
  fingerGuide.setTargets(targetBlock.letters.map((l) => l.step));
  renderTargetBar(targetBar, {
    letters: targetBlock.letters.map((l) => l.label), done: targetBlock.done, total: targetBlock.total, finished,
    // Names fit the bar for one or two fingers; with more, the letters say enough.
    fingers: targetBlock.fingers && targetBlock.fingers.length <= 2 ? targetBlock.fingers.map((f) => t(`finger.${f}`)).join(' · ') : null,
  }, finished ? null : endTarget);
}

/** Each letter's number before the block, and in the block so far (enough tries only). */
function targetLive(block: TargetBlock): LiveRow[] {
  const attempts = firstAttempts([...block.events, ...drillEvents]);
  return block.letters.map((l) => {
    const mine = attempts.filter((a) => a.expected === l.step);
    const before = letterValue(l) || letterValue({ ...l, reason: 'errors' });
    if (l.reason === 'slow') {
      const ms = mine.flatMap((a) => (a.logLatency === null ? [] : [Math.exp(a.logLatency)])).sort((a, b) => a - b);
      if (ms.length < 5) return { label: l.label, before, now: null, ok: false };
      const median = ms[Math.floor(ms.length / 2)];
      return { label: l.label, before, now: t('gate.ms', { ms: Math.round(median) }), ok: median <= l.targetMs };
    }
    if (mine.length < 5) return { label: l.label, before, now: null, ok: false };
    const r = mine.filter((a) => a.error).length / mine.length;
    return { label: l.label, before, now: letterValue({ reason: 'errors', errorRate: r, latencyMs: 0 }), ok: r <= l.maxErrorRate };
  });
}

function showTargetSummary(): void {
  const block = targetBlock;
  if (!block || !model || !curriculum) return;
  const state = curriculum;
  const rows: SummaryRow[] = block.letters.map((l) => {
    const stats = stepStats(model!, l.step, state);
    const gap = barGap(stats, state);
    const slow = l.reason === 'slow';
    return {
      label: l.label,
      reason: l.reason,
      before: slow ? l.latencyMs : l.errorRate,
      after: slow ? stats?.latencyMs ?? l.latencyMs : stats?.errorRate ?? l.errorRate,
      goal: slow ? gap.targetMs : gap.maxErrorRate,
      met: !gap.errors && !gap.slow,
    };
  });
  const path = learningPath(state, corpus(), model);
  const remaining = path.blocking.filter((k) => /^\p{L}$/u.test(k));
  const notMet = block.letters.filter((_, i) => !rows[i].met);
  const drills = block.done;
  // Shown as finished until the learner goes on; Enter or any start then leaves the block.
  block.done = block.total;
  renderTargetMode();
  drillGateEl.hidden = true;
  drillFocusEl.classList.add('is-empty');
  accountNudge.hidden = true;
  const again = notMet.length > 0 ? () => startTarget({ letters: notMet, setup: block.setup }) : null;
  redrawResult = () => renderTargetSummary(resultEl, {
    rows,
    drills,
    seconds: (Date.now() - block.startedAt) / 1000,
    unlocked: block.unlocked === null ? null : block.unlocked === CAPITALS ? stageName('capitals') : keyCap(block.unlocked),
    next: path.next === null ? null : path.next === CAPITALS ? stageName('capitals') : keyCap(path.next),
    remaining: remaining.map(keyCap),
  }, again, t('target.again', { keys: notMet.map((l) => l.label).join(' ') }), () => {
    if (finishing) return;
    targetBlock = null;
    startDrill().catch((err) => console.error('Failed to start drill', err));
  });
  redrawResult();
  practiceView.classList.add('showing-result');
  // Ended mid-drill: that drill is dropped, and Enter goes on as after a finished one.
  if (!session.done) session = new TypingSession('', context);
}

/** The suggestion for the result card, when the learner has been stuck long enough; null otherwise. */
function targetOffer(state: CurriculumState, clear: () => void): TargetOffer | null {
  if (targetBlock || offeredTarget || !model || !offerTarget(state)) return null;
  const letters = targetLetters();
  const picked = chosenLetters(letters, 'blocking', DEFAULT_DRILL_PARAMS.targetMaxLetters);
  const next = unlockSteps(corpus(), context.layout).find((k) => !state.unlocked.includes(k));
  if (picked.length === 0 || next === undefined) return null;
  offeredTarget = true;
  // The blocking letters gathered on one finger: offer that finger first.
  const cluster = clusteredFinger(targetFingers(letters, context.layout));
  return {
    stuck: state.blockedDrills,
    next: next === CAPITALS ? stageName('capitals') : keyCap(next),
    keys: picked.map((l) => ({ label: l.label, value: letterValue(l), reason: l.reason })),
    minutes: targetMinutes(),
    finger: cluster === null ? null : {
      name: t(`finger.${cluster.id}`),
      keys: cluster.letters.filter((l) => l.blocking).map((l) => l.label),
      start: () => startTarget({ letters: cluster.letters, fingers: [cluster.id] }),
    },
    start: () => startTarget({ letters: picked }),
    later: () => {
      clear();
      if (!curriculum) return;
      curriculum = snoozeTarget(curriculum);
      saveCurriculum(curriculum);
    },
  };
}

// Unlocks every letter, capital, mark and digit at once, keeping the level; the drills then work on whatever is weak.
$('unlock-all').addEventListener('click', async () => {
  if (!confirm(t('settings.unlockAllConfirm'))) return;
  closeSettings(false);
  const state = await currentCurriculum();
  const unlocked = new Set(state.unlocked);
  curriculum = { ...state, unlocked: [...state.unlocked, ...unlockSteps(corpus(), context.layout).filter((s) => !unlocked.has(s))], focusKey: null, blocker: null, blockedDrills: 0 };
  saveCurriculum(curriculum);
  startDrill('core').catch((err) => console.error('Failed to start drill', err));
});

$('reset-lessons').addEventListener('click', () => {
  if (!confirm(t('settings.resetConfirm'))) return;
  closeSettings(false);
  clearCurriculum(context);
  curriculum = initialCurriculum(corpus(), context);
  saveCurriculum(curriculum);
  startDrill('core').catch((err) => console.error('Failed to start drill', err));
});

// --- Break reminders ---
//
// fatigue.ts compares each drill with what the weakness model expects and
// flags a drop against earlier in the same stretch, or a long stretch. The
// suggestion shows under the drill summary; the learner can take the break
// (a countdown) or keep going, which quiets it for a few drills.

const breakToggle = $<HTMLInputElement>('break-toggle');
const breakCard = $('break-card');
const breakText = $('break-text');
const breakTimer = $('break-timer');
const breakStart = $('break-start');
const breakBack = $('break-back');
const breakSkip = $('break-skip');
const fatigue = new FatigueTracker();
/** Whether the current drill was typed in accuracy recovery, where slowing down is the point. */
let slowOnPurpose = false;
/** When the running break ends; null when not on a break. */
let breakEndsAt: number | null = null;
let breakTick: ReturnType<typeof setInterval> | undefined;

breakToggle.checked = loadBreakRemindersSetting();
breakToggle.addEventListener('change', () => {
  saveBreakRemindersSetting(breakToggle.checked);
  if (!breakToggle.checked && breakEndsAt === null) hideBreakCard();
  renderCoach();
});

/** The signal behind the break suggestion on screen, so it can be redrawn in another language. */
let breakSignal: FatigueSignal | null = null;

function breakMessage(s: FatigueSignal): string {
  switch (s.type) {
    case 'accuracy': return t('break.accuracy', { before: pct(s.accuracyBefore), now: pct(s.accuracyNow) });
    case 'speed': return t('break.speed', { slower: pct(s.slowerBy) });
    case 'long': return t('break.long', { n: s.minutes });
  }
}

/** Fills the break card's text for the step it is in: suggestion, countdown, or over. */
function renderBreakText(): void {
  breakStart.textContent = t('break.start', { n: DEFAULT_FATIGUE_PARAMS.breakMinutes });
  if (breakTimer.hidden) {
    if (breakSignal) breakText.textContent = breakMessage(breakSignal);
    return;
  }
  breakText.textContent = t('break.advice');
  if (breakEndsAt === null) {
    breakTimer.textContent = t('break.over');
    breakBack.textContent = t('break.next');
  } else {
    breakBack.textContent = t('break.back');
  }
}

function showBreakCard(signal: FatigueSignal): void {
  breakSignal = signal;
  breakText.textContent = breakMessage(signal);
  breakTimer.hidden = true;
  breakStart.hidden = false;
  breakBack.hidden = true;
  breakSkip.hidden = false;
  breakCard.hidden = false;
  renderCoach();
}

function hideBreakCard(): void {
  clearInterval(breakTick);
  breakEndsAt = null;
  breakCard.hidden = true;
  renderCoach();
}

function renderBreakTimer(): void {
  if (breakEndsAt === null) return;
  const left = Math.max(0, Math.ceil((breakEndsAt - Date.now()) / 1000));
  if (left === 0) {
    clearInterval(breakTick);
    breakEndsAt = null;
    renderBreakText();
    return;
  }
  breakTimer.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

breakStart.addEventListener('click', () => {
  breakEndsAt = Date.now() + DEFAULT_FATIGUE_PARAMS.breakMinutes * 60_000;
  breakTimer.hidden = false;
  breakStart.hidden = true;
  breakSkip.hidden = true;
  breakBack.hidden = false;
  renderBreakText();
  renderBreakTimer();
  breakTick = setInterval(renderBreakTimer, 1000);
});
breakBack.addEventListener('click', () => {
  // The break counts if it was long enough to rest; a quick return is the same as keeping going.
  const rested = breakEndsAt === null ||
    breakEndsAt - Date.now() <= (DEFAULT_FATIGUE_PARAMS.breakMinutes - DEFAULT_FATIGUE_PARAMS.restMinutes) * 60_000;
  if (rested) fatigue.reset();
  else fatigue.snooze();
  hideBreakCard();
  if (!finishing) startDrill().catch((err) => console.error('Failed to start drill', err));
});
breakSkip.addEventListener('click', () => {
  fatigue.snooze();
  hideBreakCard();
  inputEl.focus();
});

// --- Practice language ---
//
// Each language has its own curriculum and its own slice of the keystroke
// log (both keyed by language and layout), so switching back and forth
// keeps progress in each.

// A thin bar along the top while a language's words are fetched; only on a
// slow connection, so a quick load doesn't flash.
const loadBar = $('load-bar');
let loadsInFlight = 0;

async function withLoadBar<T>(work: Promise<T>): Promise<T> {
  loadsInFlight++;
  const show = setTimeout(() => { loadBar.hidden = false; }, 150);
  try {
    return await work;
  } finally {
    clearTimeout(show);
    if (--loadsInFlight === 0) loadBar.hidden = true;
  }
}

/** The language most recently picked, while its corpus is still being fetched. */
let pendingLanguage: string | null = null;

/**
 * Switches the practice language once its corpus is loaded (so everything
 * working in `context.language` can read it synchronously) and, unless
 * `start` is false, starts a drill in it.
 */
async function setLanguage(language: string, start = true): Promise<void> {
  // A finished drill is still being scored under the old language: keep it.
  if (finishing || language === (pendingLanguage ?? context.language)) return;
  pendingLanguage = language;
  try {
    await withLoadBar(loadCorpus(language));
  } catch (err) {
    if (pendingLanguage === language) pendingLanguage = null;
    throw err;
  }
  // A later pick wins; a drill that finished meanwhile is scored under the old language.
  if (pendingLanguage !== language || finishing) return;
  pendingLanguage = null;
  context.language = language;
  saveLanguageSetting(context.language);
  // The fatigue yardstick is a model of the old language's keys.
  fatigue.reset();
  drill = null;
  renderLanguage();
  if (start) startDrill().catch((err) => console.error('Failed to start drill', err));
}

function renderLanguage(): void {
  const lang = availableLanguages().find((c) => c.language === context.language);
  $('language-name').textContent = lang?.name ?? context.language;
  $('language-options').replaceChildren(...availableLanguages().map((c) =>
    menuItem(withFlag(c.language, c.name), '', c.language === context.language, () => {
      setLanguage(c.language).catch((err) => console.error('Failed to switch language', err));
    })));
}

// --- Keyboard layout ---
//
// Three sources, strongest last: the browser language (a guess), the
// browser's Keyboard API (Chrome/Edge report the OS layout directly), and
// the keys the user actually presses (which physical key produced which
// character). The user can always override in the picker; after that,
// detection only suggests a switch instead of making it.

const layoutStatus = $('layout-status');
const suggestBox = $('layout-suggest');
const observer = new KeyObserver();
let suggested: string | null = null;
/** The keyboard profile set to the suggested layout, which "Switch" then switches to. */
let suggestedKeyboard: string | null = null;
/** Suggestions the user answered "Keep mine" to, so they are not asked again this visit. */
const declined = new Set<string>();

const layoutName = (id: string) => tMaybe(`layout.${id}`) ?? getLayout(id)?.name ?? id;
/** Short name for the top bar: the letter order ("QWERTZ") when the name ends in one, else the whole name. */
const layoutShortName = (id: string) => {
  const name = layoutName(id);
  return /\b(QWERTY|QWERTZ|AZERTY)$/.exec(name)?.[1] ?? name;
};

function renderLayout(): void {
  $('layout-name').textContent = layoutShortName(layoutSetting.layout);
  $('context-btn').title = `${t('menu.practiceLanguage')} · ${t('menu.layoutTitle', { name: layoutName(layoutSetting.layout) })}`;
  $('layout-options').replaceChildren(...LAYOUTS.map((l) => menuItem(layoutName(l.id), '', l.id === layoutSetting.layout, () => {
    setLayout(l.id, 'user').catch((err) => console.error('Failed to update layout', err));
  })));
  layoutStatus.textContent = t(`layout.source.${layoutSetting.source}`);
}

function showSuggestion(id: string | null): void {
  suggested = id;
  suggestBox.hidden = id === null;
  if (id !== null) {
    // With keyboard profiles, typing that fits another keyboard's layout probably means that keyboard.
    const kb = currentKeyboard();
    const other = kb === null ? null : keyboardWithLayout(keyboards, id, kb);
    suggestedKeyboard = other?.id ?? null;
    $('layout-suggest-text').textContent = other
      ? t('keyboards.suggest', { detected: layoutName(id), name: keyboardName(other) })
      : t('layout.suggest', { detected: layoutName(id), current: layoutName(layoutSetting.layout) });
  }
}

async function setLayout(layout: string, source: LayoutSetting['source']): Promise<void> {
  const changed = layout !== layoutSetting.layout;
  layoutSetting = { layout, source };
  saveLayoutSetting(layoutSetting);
  context.layout = layout;
  session.setLayout(layout);
  fingerGuide.setLayout(layout);
  renderText();
  renderLayout();
  showSuggestion(null);
  onboarding.layoutChanged();
  rememberLayout(layout);
  if (changed) {
    // Keystrokes already logged in this text (and any earlier session whose own
    // keys contradict its tag) were recorded under the wrong layout: retag them.
    const plan = relabelPlan(await store.all(), layout, 'evidence');
    await store.relabelSessions(plan);
  }
  await backfillLegacyLog();
}

/**
 * Before layout detection, every keystroke was tagged US QWERTY whatever the
 * keyboard was. Once the layout is known (not just guessed), retag that old
 * history once. Sessions whose own keys prove a different layout keep it.
 */
async function backfillLegacyLog(): Promise<void> {
  if (layoutSetting.source === 'guessed' || backfillDone()) return;
  const plan = relabelPlan(await store.all(), layoutSetting.layout, 'backfill');
  await store.relabelSessions(plan);
  markBackfillDone();
}

function checkObservedLayout(): void {
  if (observer.size === 0) return;
  const d = detectLayout(observer.observations(), browserLocales);
  // Nothing typed so far contradicts the current layout.
  if (!d.layout || d.candidates.includes(layoutSetting.layout)) return showSuggestion(null);
  if (layoutSetting.source === 'user') {
    if (!declined.has(d.layout) && suggested !== d.layout) showSuggestion(d.layout);
    return;
  }
  setLayout(d.layout, d.confidence === 'high' ? 'detected' : 'guessed').catch((err) =>
    console.error('Failed to update layout', err),
  );
}

async function detectFromBrowser(): Promise<void> {
  if (layoutSetting.source === 'user') return;
  const map = await browserLayoutMap();
  if (!map) return;
  const d = detectLayout(map, browserLocales);
  // The Keyboard API reports the real OS layout; a tie only means layouts that share a base layer.
  if (d.layout) await setLayout(d.layout, 'detected');
}

$('layout-suggest-yes').addEventListener('click', () => {
  if (suggestedKeyboard) setKeyboard(suggestedKeyboard);
  else if (suggested) setLayout(suggested, 'user').catch((err) => console.error('Failed to update layout', err));
  inputEl.focus();
});
$('layout-suggest-no').addEventListener('click', () => {
  if (suggested) declined.add(suggested);
  // Keeping the current layout is a confirmation of it.
  setLayout(layoutSetting.layout, 'user').catch((err) => console.error('Failed to update layout', err));
  inputEl.focus();
});

// --- Keyboard profiles ---
//
// For learners with several physical keyboards: each keeps its own
// statistics, and drills adapt to the one in use. Browsers cannot tell
// keyboards apart, so the learner picks one in the top-bar menu; switching
// also switches to the layout last used on it. Off unless turned on in
// Settings. See keyboards.ts.

const keyboardsToggle = $<HTMLInputElement>('keyboards-toggle');
const keyboardList = $('keyboard-list');

const keyboardName = (k: KeyboardProfile) => k.name || t(k.id === MAIN_KEYBOARD ? 'keyboards.mainName' : 'keyboards.unnamed');

function renderKeyboards(): void {
  const kb = currentKeyboard();
  const list = visibleKeyboards(keyboards);
  const active = list.find((k) => k.id === kb) ?? list[0];
  keyboardsToggle.checked = kb !== null;
  for (const el of [$('keyboard-name'), document.querySelector<HTMLElement>('.keyboard-sep')!, $('keyboard-section'), $('keyboards-manage')]) {
    el.hidden = kb === null;
  }
  $('keyboard-name').textContent = kb === null ? '' : keyboardName(active);
  $('keyboard-options').replaceChildren(...list.map((k) =>
    menuItem(keyboardName(k), k.layout ? layoutShortName(k.layout) : '', k.id === kb, () => setKeyboard(k.id))));

  // Rebuilt in place; the name field being edited keeps the focus.
  const editing = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-keyboard]')?.dataset.keyboard;
  keyboardList.replaceChildren(...list.map((k) => keyboardRow(k, k.id === kb)));
  if (editing) keyboardList.querySelector<HTMLInputElement>(`[data-keyboard="${editing}"] input`)?.focus();
  $('keyboard-add').hidden = list.length >= MAX_KEYBOARDS;
}

function keyboardRow(k: KeyboardProfile, active: boolean): HTMLLIElement {
  const row = Object.assign(document.createElement('li'), { className: `kbp-row${active ? ' active' : ''}` });
  row.dataset.keyboard = k.id;
  const name = Object.assign(document.createElement('input'), {
    type: 'text', className: 'account-input', value: keyboardName(k), maxLength: MAX_NAME_LENGTH,
  });
  name.setAttribute('aria-label', t('keyboards.nameLabel'));
  name.addEventListener('change', () => {
    let value = name.value.trim().slice(0, MAX_NAME_LENGTH);
    // The main keyboard's default name stays unset, so it follows the interface language.
    if (k.id === MAIN_KEYBOARD && (!value || value === t('keyboards.mainName'))) value = '';
    if (!value && k.id !== MAIN_KEYBOARD) name.value = keyboardName(k);
    else if (value !== k.name) updateKeyboard({ ...k, name: value });
  });
  const meta = Object.assign(document.createElement('span'), {
    className: 'kbp-meta', textContent: k.layout ? layoutShortName(k.layout) : '',
  });
  const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'kbp-remove', textContent: '✕' });
  remove.setAttribute('aria-label', t('keyboards.remove', { name: keyboardName(k) }));
  remove.title = t('keyboards.remove', { name: keyboardName(k) });
  // The main keyboard holds everything typed before profiles were on, so it stays.
  remove.disabled = k.id === MAIN_KEYBOARD;
  remove.addEventListener('click', () => {
    removeKeyboard(k).catch((err) => console.error('Failed to remove keyboard', err));
  });
  row.append(name, meta, remove);
  return row;
}

/** Saves a changed profile and sends it to the account. */
function updateKeyboard(k: KeyboardProfile): void {
  keyboards = { ...keyboards, [k.id]: { ...k, at: Date.now() } };
  saveKeyboards(keyboards);
  renderKeyboards();
  account.push().catch((err) => console.error('Sync failed', err));
}

/** Starts the next drill afresh, so it adapts to the keyboard now in use. */
function restartForKeyboard(): void {
  showSuggestion(null);
  fatigue.reset();
  drill = null;
  renderKeyboards();
  startDrill().catch((err) => console.error('Failed to start drill', err));
}

function setKeyboard(id: string): void {
  // A finished drill is still being scored on the old keyboard: keep it.
  if (finishing || id === currentKeyboard()) return;
  keyboardSettings = { ...keyboardSettings, active: id };
  saveKeyboardSettings(keyboardSettings);
  const layout = keyboards[id]?.layout;
  if (layout && layout !== layoutSetting.layout && getLayout(layout)) {
    setLayout(layout, 'user').catch((err) => console.error('Failed to update layout', err));
  }
  restartForKeyboard();
}

/** The layout in use is remembered on the keyboard in use. */
function rememberLayout(layout: string): void {
  const kb = currentKeyboard();
  if (kb === null) return;
  const k = keyboards[kb] ?? mainKeyboard(Date.now());
  if (k.layout === layout) return;
  keyboards = { ...keyboards, [k.id]: { ...k, layout, at: Date.now() } };
  saveKeyboards(keyboards);
  renderKeyboards();
}

async function removeKeyboard(k: KeyboardProfile): Promise<void> {
  const synced = account.state.signedIn;
  if (!confirm(t(synced ? 'keyboards.removeConfirmSynced' : 'keyboards.removeConfirm', { name: keyboardName(k) }))) return;
  if (synced) {
    // Server first: otherwise the next sync would bring the deleted rounds back.
    try {
      await account.clearRemoteKeyboard(k.id);
    } catch (err) {
      console.error('Failed to delete synced rounds of keyboard', err);
      alert(t('keyboards.removeFailed'));
      return;
    }
  }
  const wasActive = currentKeyboard() === k.id;
  // Kept as removed, so the removal reaches the learner's other devices.
  updateKeyboard({ ...k, deleted: true });
  await store.deleteSessions(await store.sessionsOnKeyboard(k.id));
  if (wasActive) {
    keyboardSettings = { ...keyboardSettings, active: MAIN_KEYBOARD };
    saveKeyboardSettings(keyboardSettings);
    if (!finishing) restartForKeyboard();
  }
}

keyboardsToggle.addEventListener('change', () => {
  keyboardSettings = { ...keyboardSettings, enabled: keyboardsToggle.checked };
  saveKeyboardSettings(keyboardSettings);
  // Turned on for the first time: everything typed so far was on the main keyboard.
  if (keyboardsToggle.checked && !keyboards[MAIN_KEYBOARD]) {
    keyboards = { ...keyboards, [MAIN_KEYBOARD]: mainKeyboard(Date.now(), layoutSetting.layout) };
    saveKeyboards(keyboards);
  }
  // The next drill picks up the new statistics; the one on screen carries on.
  renderKeyboards();
});

$('keyboard-add').addEventListener('click', () => {
  const list = visibleKeyboards(keyboards);
  if (list.length >= MAX_KEYBOARDS) return;
  const now = Date.now();
  const id = newKeyboardId(now);
  if (!keyboards[MAIN_KEYBOARD]) keyboards = { ...keyboards, [MAIN_KEYBOARD]: mainKeyboard(now, layoutSetting.layout) };
  updateKeyboard({ id, name: t('keyboards.newName', { n: list.length + 1 }), layout: layoutSetting.layout, created: now, at: now });
  const input = keyboardList.querySelector<HTMLInputElement>(`[data-keyboard="${id}"] input`);
  input?.focus();
  input?.select();
});

$('keyboard-manage').addEventListener('click', () => {
  openSettings();
  $('keyboards-group').scrollIntoView({ block: 'nearest' });
  $('keyboard-add').focus();
});

// --- Log inspector ---

function showChar(c: string | null): string {
  if (c === null) return '';
  return c === ' ' ? '␣' : c;
}

async function renderLog(): Promise<void> {
  const events = await store.all();
  const errors = events.filter((e) => !e.correct).length;
  const sessions = new Set(events.map((e) => e.sessionId)).size;
  logSummary.textContent =
    t('log.summary', { keys: num(events.length), errors: num(errors), sessions: num(sessions) }) +
    (events.length > LOG_TABLE_LIMIT ? ' ' + t('log.showingLatest', { n: num(LOG_TABLE_LIMIT) }) : '');

  const frag = document.createDocumentFragment();
  for (const e of events.slice(-LOG_TABLE_LIMIT).reverse()) {
    const tr = document.createElement('tr');
    if (!e.correct) tr.className = 'wrong';
    const cells = [
      new Date(e.timestamp).toLocaleTimeString(uiLanguage()),
      e.sessionId,
      `${e.language} · ${e.layout}`,
      String(e.position),
      showChar(e.expected),
      showChar(e.actual),
      e.code === null ? '' : keyLabel(e.layout, e.code),
      showChar(e.prevExpected),
      showChar(e.prevActual),
      e.latencyMs === null ? '' : String(e.latencyMs),
      e.correct ? '✓' : '✗',
    ];
    for (const c of cells) {
      const td = document.createElement('td');
      td.textContent = c;
      tr.append(td);
    }
    // Key column shows the key as labelled on the layout; the raw physical code is in the tooltip.
    if (e.code) (tr.children[6] as HTMLElement).title = e.code;
    frag.append(tr);
  }
  logRows.replaceChildren(frag);
}

function download(name: string, type: string, body: string): void {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

$('export-json').addEventListener('click', async () => {
  download('keystrokes.json', 'application/json', JSON.stringify(await store.all(), null, 2));
});
$('export-csv').addEventListener('click', async () => {
  download('keystrokes.csv', 'text/csv', toCsv(await store.all()));
});
$('clear-log').addEventListener('click', async () => {
  const synced = account.state.signedIn;
  if (!confirm(t(synced ? 'log.clearConfirmSynced' : 'log.clearConfirm'))) return;
  if (synced) {
    // Server first: otherwise the next sync would bring the deleted rounds back.
    try {
      await account.clearRemoteSessions();
    } catch (err) {
      console.error('Failed to clear synced keystrokes', err);
      alert(t('log.clearFailed'));
      return;
    }
  }
  await store.clear();
  await renderLog();
});

// --- Progress ---

/** Practice days a week and minutes a day; per device, like the other settings. */
let goal = loadGoal();

const RANGE_KEY = 'typing-trainer.progressRange';
/** The keyboard the Progress page is narrowed to; all of them unless the learner picks one. */
const PROGRESS_KEYBOARD_KEY = 'typing-trainer.progressKeyboard';
let progressKeyboard: string | null = null;
try { progressKeyboard = localStorage.getItem(PROGRESS_KEYBOARD_KEY) || null; } catch { /* storage blocked: all keyboards */ }
let progressRange: Range = 30;
try {
  const saved = localStorage.getItem(RANGE_KEY);
  if (saved === '7' || saved === '30') progressRange = Number(saved) as Range;
  else if (saved === 'all') progressRange = 'all';
} catch { /* storage blocked: keep the default */ }

/** Renders the Progress page, then scrolls to the card a coach bubble asked for. */
async function showProgress(section?: ProgressSection): Promise<void> {
  try {
    const lang = availableLanguages().find((c) => c.language === context.language)?.name ?? context.language;
    await renderProgress(store, context, {
      range: progressRange, contextName: `${lang} · ${layoutName(context.layout)}`, path: coachPath,
      keyboards: currentKeyboard() === null ? null : {
        list: visibleKeyboards(keyboards).map((k) => ({ id: k.id, name: keyboardName(k) })),
        filter: progressKeyboard,
        onFilter: (id) => {
          progressKeyboard = id;
          try { localStorage.setItem(PROGRESS_KEYBOARD_KEY, id ?? ''); } catch { /* not remembered */ }
          void showProgress();
        },
      },
      goal, onGoal: (g) => {
        goal = g;
        saveGoal(g);
        void showProgress();
      },
      onTargetFinger: (id) => {
        showView('practice');
        window.scrollTo(0, 0);
        // After this click is done, or the picker's outside-click closes it right away.
        setTimeout(() => openTargetPicker(null, [id]), 0);
      },
      plan: loadPlan(),
      onPlan: (p) => {
        savePlan(p);
        void showProgress();
      },
      mastered: masteredSteps(),
    });
    // With no practice in this language yet the rest of the page is hidden; the buddies card stays.
    const buddiesCard = $('progress-buddies');
    if ($('progress-body').hidden) $('progress-empty').after(buddiesCard);
    else $('progress-plan').after(buddiesCard);
    void buddiesView.refresh();
    if (section) revealSection(section);
  } catch (err) {
    console.error('Failed to render progress', err);
  }
}

document.querySelectorAll<HTMLButtonElement>('[data-range]').forEach((b) =>
  b.addEventListener('click', () => {
    const v = b.dataset.range!;
    progressRange = v === 'all' ? 'all' : (Number(v) as Range);
    try { localStorage.setItem(RANGE_KEY, v); } catch { /* not remembered */ }
    void showProgress();
  }),
);
$('progress-start').addEventListener('click', () => showView('practice'));

// --- Navigation, menus and settings ---

type View = 'practice' | 'progress' | 'log' | 'profile';

function showView(view: View, section?: ProgressSection): void {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => {
    const on = b.dataset.view === view;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  coach.close(false);
  $('practice-view').hidden = view !== 'practice';
  $('log-view').hidden = view !== 'log';
  $('progress-view').hidden = view !== 'progress';
  $('profile-view').hidden = view !== 'profile';
  if (view === 'log') renderLog();
  else if (view === 'profile') {
    profileView.render();
    profileView.focus();
  }
  else if (view === 'progress') void showProgress(section);
  else inputEl.focus();
}

document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((btn) => {
  btn.addEventListener('click', () => showView(btn.dataset.view as View));
});
$('log-back').addEventListener('click', () => showView('practice'));
$('profile-back').addEventListener('click', () => showView('practice'));

/** One choice in a top-bar menu, with a tick on the current one. */
function menuItem(label: string | (Node | string)[], detail: string, checked: boolean, pick: () => void): HTMLButtonElement {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'menu-item' });
  b.setAttribute('role', 'menuitemradio');
  b.setAttribute('aria-checked', String(checked));
  b.append(...(Array.isArray(label) ? label : [label]));
  if (detail) b.append(Object.assign(document.createElement('small'), { textContent: detail }));
  b.addEventListener('click', () => {
    closeMenus();
    pick();
    inputEl.focus();
  });
  return b;
}

const menus = [
  { btn: $('context-btn'), menu: $('context-menu') },
  { btn: $('account-btn'), menu: $('account-pop') },
];

function closeMenus(): void {
  for (const m of menus) {
    m.menu.hidden = true;
    m.btn.setAttribute('aria-expanded', 'false');
  }
}

for (const m of menus) {
  m.btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = m.menu.hidden;
    closeMenus();
    coach.close(false);
    m.menu.hidden = !open;
    m.btn.setAttribute('aria-expanded', String(open));
    if (open && m.menu.id === 'account-pop') openAccount();
    else if (open) m.menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  });
  m.menu.addEventListener('click', (e) => e.stopPropagation());
}

const drawer = $('settings-drawer');
const settingsBtn = $('settings-btn');

function openSettings(): void {
  closeMenus();
  coach.close(false);
  drawer.hidden = false;
  settingsBtn.setAttribute('aria-expanded', 'true');
  $('settings-close').focus();
}

function closeSettings(refocus = true): void {
  if (drawer.hidden) return;
  drawer.hidden = true;
  settingsBtn.setAttribute('aria-expanded', 'false');
  if (refocus) inputEl.focus();
}

settingsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (drawer.hidden) openSettings();
  else closeSettings();
});
$('settings-close').addEventListener('click', () => closeSettings());
drawer.addEventListener('click', (e) => e.stopPropagation());
$('open-log').addEventListener('click', () => {
  closeSettings(false);
  showView('log');
});

document.addEventListener('click', () => {
  closeMenus();
  closeSettings(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const menuOpen = menus.some((m) => !m.menu.hidden);
  if (menuOpen) {
    closeMenus();
    inputEl.focus();
  } else closeSettings();
});

// Theme: follows the system unless the learner picks light or dark.
let theme: Theme = loadThemeSetting();

function applyTheme(): void {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = theme;
  document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach((b) =>
    b.setAttribute('aria-checked', String(b.dataset.themeChoice === theme)));
}

document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach((b) => {
  b.addEventListener('click', () => {
    theme = b.dataset.themeChoice as Theme;
    saveThemeSetting(theme);
    applyTheme();
  });
});
applyTheme();

// --- First-run setup ---
//
// A first visit gets the short setup: the placement test, starting from the
// line typed on the landing page if there was one, then straight into lesson
// 1; "How it works" follows the first round. Settings opens the full setup
// (keyboard check, where to start, how it works). See onboarding.ts. The top
// bar stays out of the way meanwhile.

const onboarding = new Onboarding($('onboarding-view'), {
  context: () => context,
  layoutSource: () => layoutSetting.source,
  hasLessons: () => loadCurriculum(context) !== null,
  setLanguage: (language) => setLanguage(language, false),
  setLayout,
  log: (event) => store.add(onKeyboard(event)),
  signedIn: () => account.state.signedIn,
  // Deferred past the click, which would otherwise reach the document and close the panel again.
  openAccount: (kind) => setTimeout(() => openAccount(kind), 0),
  finish: (lessons, quick) => {
    saveOnboardedSetting();
    if (quick) setMethodPending(true);
    // Saved even when it was only guessed, so the next visit keeps it (see startLanguage).
    saveLanguageSetting(context.language);
    document.body.classList.remove('onboarding');
    practiceView.hidden = false;
    if (lessons) {
      saveCurriculum(lessons);
      curriculum = lessons;
    }
    startDrill(lessons ? 'core' : undefined).catch((err) => console.error('Failed to start drill', err));
  },
}, browserLocales);

/** The extras test's button label for the stage the learner is in, or null while it cannot run (letters left, all done). */
function extrasLabel(): string | null {
  const stage = curriculum ? extrasStage(curriculum, corpus()) : null;
  return stage ? t('extras.pathOffer', { stage: stageName(stage) }) : null;
}

/** The extras test from the learning path: capitals, punctuation or digits unlocked by a short test. */
function openExtrasTest(): void {
  if (!curriculum || !extrasLabel()) return;
  showView('practice');
  closeSettings(false);
  practiceView.hidden = true;
  document.body.classList.add('onboarding');
  onboarding.openExtras(curriculum);
}

function openOnboarding(): void {
  showView('practice');
  closeSettings(false);
  practiceView.hidden = true;
  document.body.classList.add('onboarding');
  onboarding.open();
}

$('rerun-setup').addEventListener('click', openOnboarding);

/** The first visit's setup, carrying on from the landing page's line if one was typed there. */
async function openFirstRun(): Promise<void> {
  const test = takeLandingTest();
  if (test && availableLanguages().some((c) => c.language === test.language)) {
    await setLanguage(test.language, false);
    if (test.layoutSource === 'detected' && layoutSetting.source !== 'user') await setLayout(test.layout, 'detected');
    // Logged like any placement keystrokes, under the layout now in use.
    await Promise.all(test.events.map((e) => store.add(onKeyboard({ ...e, language: context.language, layout: context.layout }))));
  }
  showView('practice');
  closeSettings(false);
  practiceView.hidden = true;
  document.body.classList.add('onboarding');
  onboarding.openQuick(test?.language === context.language ? test.events : []);
}

// --- How it works, after the first round ---
//
// The four points of the method, shown once after a first visit's first
// round: by then the learner has felt each of them.

const METHOD_KEY = 'typing-trainer.method-pending';
const methodPop = $('method-pop');

function setMethodPending(on: boolean): void {
  try {
    if (on) localStorage.setItem(METHOD_KEY, '1');
    else localStorage.removeItem(METHOD_KEY);
  } catch { /* storage blocked: it is shown now or not at all */ }
}

function methodPending(): boolean {
  try { return localStorage.getItem(METHOD_KEY) === '1'; } catch { return false; }
}

function renderMethod(): void {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) =>
    Object.assign(document.createElement(tag), { className: cls }, text === undefined ? {} : { textContent: text });
  const card = el('div', 'ob-card method-card');
  const title = el('h2', '', t('onboarding.methodTitle'));
  title.id = 'method-title';
  const list = el('ol', 'ob-method');
  ([1, 2, 3, 4] as const).forEach((n) => {
    const li = el('li');
    const body = el('div');
    body.append(el('b', '', t(`onboarding.method${n}Title`)), el('p', '', t(`onboarding.method${n}`, { acc: pct(0.92) })));
    li.append(el('span', 'ob-num', String(n)), body);
    list.append(li);
  });
  const ok = el('button', 'primary', t('method.ok'));
  ok.type = 'button';
  ok.addEventListener('click', closeMethod);
  const foot = el('div', 'ob-foot');
  foot.append(ok);
  card.append(title, el('p', 'ob-intro', t('method.after')), list, el('p', 'ob-note', t('onboarding.methodTip')), foot);
  methodPop.replaceChildren(card);
}

function showMethod(): void {
  setMethodPending(false);
  renderMethod();
  methodPop.hidden = false;
  methodPop.querySelector<HTMLButtonElement>('button.primary')?.focus();
}

function closeMethod(): void {
  methodPop.hidden = true;
  inputEl.focus();
}

methodPop.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMethod();
});

// Interface language: every string on screen is redrawn in place, so a drill in progress carries on.
// A native select rather than a row of buttons: it stays one line wide however many languages there are.
const uiLanguageEl = $('ui-language') as HTMLSelectElement;

/** "auto" follows the browser language; otherwise the language the learner picked. */
let uiChoice: string = isUiLanguage(savedUiLanguage) ? savedUiLanguage : 'auto';

function renderUiLanguagePicker(): void {
  // "Automatic" names the language it settles on, so the closed select says what is shown.
  const auto = UI_LANGUAGES.find((l) => l.id === guessUiLanguage(browserLocales));
  const autoName = auto ? `${t('settings.uiAuto')} (${auto.name})` : t('settings.uiAuto');
  const autoOption = new Option(autoName, 'auto', false, uiChoice === 'auto');
  autoOption.title = t('settings.uiAutoTitle');
  uiLanguageEl.replaceChildren(autoOption, ...UI_LANGUAGES.map((l) => {
    const o = new Option(l.name, l.id, false, l.id === uiChoice);
    o.lang = l.id;
    return o;
  }));
  uiLanguageEl.value = uiChoice;
  uiLanguageEl.title = uiChoice === 'auto' ? t('settings.uiAutoTitle') : '';
  const f = flag(uiChoice);
  $('ui-language-flag').replaceChildren(...(f ? [f] : []));
}
uiLanguageEl.addEventListener('change', () => {
  uiChoice = uiLanguageEl.value;
  saveUiLanguageSetting(uiChoice);
  setUiLanguage(isUiLanguage(uiChoice) ? uiChoice : guessUiLanguage(browserLocales))
    .catch((err) => console.error('Failed to load interface language', err));
  // The language may not change (e.g. Automatic picks the one already shown); the choice did.
  renderUiLanguagePicker();
});
renderUiLanguagePicker();
renderBreakText();

onUiLanguageChange(() => {
  applyTranslations();
  renderUiLanguagePicker();
  renderLayout();
  renderKeyboards();
  if (suggested) showSuggestion(suggested);
  fingerGuide.retranslate();
  onboarding.languageChanged();
  if (!methodPop.hidden) renderMethod();
  renderDrillBar();
  renderStats();
  redrawResult?.();
  renderBreakText();
  renderBreakTimer();
  accountView.render();
  profileView.render();
  if (!accountNudge.hidden) renderNudge();
  renderFreshStart();
  buddiesView.render();
  invitePrompt.retranslate();
  if (!$('progress-view').hidden) void showProgress();
  if (!$('log-view').hidden) renderLog().catch((err) => console.error('Failed to render log', err));
});

// --- Account and sync (optional) ---
//
// Signed in, finished rounds and curricula are copied between devices; see
// sync/account.ts. Signed out, nothing here talks to a server.

const account = new Account({
  store: () => store,
  activeSession: () => (session.done ? null : session.id),
  dataChanged: () => {
    // Another device practised: pick up its curriculum and keyboards, and redraw what shows history.
    curriculum = loadCurriculum(context) ?? curriculum;
    keyboards = loadKeyboards();
    renderKeyboards();
    // Signed in during first-run setup on a new device: the lessons came along, so the setup is done.
    if (document.body.classList.contains('onboarding') && loadCurriculum(context)) onboarding.dismiss();
    renderDrillBar();
    if (!$('progress-view').hidden) void showProgress();
    if (!$('log-view').hidden) renderLog().catch((err) => console.error('Failed to render log', err));
  },
  stateChanged: (state) => {
    // Signed in from the dialog: close it, the top-bar button now shows who is signed in.
    if (state.signedIn && $('account-pop').classList.contains('as-dialog') && !$('account-pop').hidden) closeMenus();
    accountView.update(state);
    profileView.update(state);
    // Came in through a password-reset link: the new password is chosen there.
    if (state.signedIn && state.choosePassword && $('profile-view').hidden) showView('profile');
    if (state.signedIn) accountNudge.hidden = true;
    // An e-mail link that did not sign in: the panel says why and offers the code instead.
    if (!state.signedIn && state.linkFailed) setTimeout(() => openAccount('signin'), 0);
    onboarding.accountChanged();
    buddiesView.update(state);
    invitePrompt.update(state);
  },
});
// --- Training buddies ---
//
// Friends in a small group see each other's weekly goal and streak (see
// sync/buddies.ts). Only with an account, and only for people who joined
// through an invite link.

takeInviteFromUrl();
const buddyDeps: BuddiesDeps = {
  stats: async (): Promise<BuddyStats> => {
    const now = Date.now();
    const sessions = sessionSummaries(await store.all());
    const st = goalStreak(dailyActiveMs(sessions), goal, now);
    const wpm = periodTotals(sessions, startOfWeek(now), Infinity).wpm;
    return {
      week_start: isoDate(startOfWeek(now)), goal_days: goal.days, days_this_week: st.daysThisWeek,
      week_streak: st.current, met_this_week: st.metThisWeek,
      wpm: loadShareSpeed() && wpm !== null ? Math.round(wpm * 10) / 10 : null,
    };
  },
  week: () => isoDate(startOfWeek(Date.now())),
  openSignIn: (kind) => setTimeout(() => openAccount(kind), 0),
  openProfile: () => openProfile(),
  openProgress: () => showView('progress', 'buddies'),
};
const buddiesView = new BuddiesView($('progress-buddies'), account, buddyDeps);
buddiesView.render();
const invitePrompt = new InvitePrompt($('buddy-invite'), account, buddyDeps);

const accountView = new AccountView($('account'), account, $<HTMLButtonElement>('account-btn'), $('account-summary'), () => openProfile(), () => {
  closeMenus();
  inputEl.focus();
});
accountView.render();
const profileView = new ProfileView($('profile'), account, () => setTimeout(() => openAccount('signin'), 0));

/**
 * Opens the account panel. Signed in, it is the small menu under the
 * top-bar button. Signed out, signing in and creating an account open as
 * one centred dialog, wherever they were asked for (top bar, setup,
 * reminder, buddies), so it always looks and sits the same.
 */
function openAccount(kind?: 'signin' | 'signup'): void {
  if (kind) accountView.show(kind);
  closeSettings(false);
  closeMenus();
  coach.close(false);
  const pop = $('account-pop');
  const dialog = !account.state.signedIn;
  pop.classList.toggle('as-dialog', dialog);
  pop.setAttribute('aria-modal', String(dialog));
  pop.hidden = false;
  $('account-btn').setAttribute('aria-expanded', 'true');
  accountView.focus();
}
/** The profile page: username, password, sync and the account. */
function openProfile(): void {
  closeMenus();
  closeSettings(false);
  showView('profile');
}

$('open-account').addEventListener('click', (e) => {
  // Not the document click that closes menus.
  e.stopPropagation();
  if (account.state.signedIn) openProfile();
  else openAccount('signin');
});

// After a few rounds, a learner without an account is offered one once, under the round's result.
const accountNudge = $('account-nudge');
const NUDGE_KEY = 'typing-trainer.account-nudge';
const NUDGE_AFTER = 3;

function nudgeDismissed(): boolean {
  try { return localStorage.getItem(NUDGE_KEY) === 'dismissed'; } catch { return true; }
}

function maybeNudge(rounds: number): void {
  if (account.state.signedIn || rounds < NUDGE_AFTER || nudgeDismissed()) return;
  renderNudge();
  accountNudge.hidden = false;
}

function renderNudge(): void {
  const create = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: t('nudge.create') });
  create.addEventListener('click', (e) => {
    e.stopPropagation();
    dismissNudge();
    openAccount('signup');
  });
  const later = Object.assign(document.createElement('button'), { type: 'button', className: 'link-btn', textContent: t('nudge.later') });
  later.addEventListener('click', () => {
    dismissNudge();
    inputEl.focus();
  });
  const actions = Object.assign(document.createElement('div'), { className: 'account-nudge-actions' });
  actions.append(create, later);
  accountNudge.replaceChildren(benefits(), actions);
}

function dismissNudge(): void {
  accountNudge.hidden = true;
  try { localStorage.setItem(NUDGE_KEY, 'dismissed'); } catch { /* shown again next time, which is fine */ }
}
/** A full sync when the learner comes back to the tab, at most this often. */
const RESYNC_MS = 5 * 60_000;
document.addEventListener('visibilitychange', () => {
  const state = account.state;
  if (document.visibilityState === 'visible' && state.signedIn && state.sync !== 'syncing' &&
    Date.now() - (state.lastSync ?? 0) > RESYNC_MS) account.syncNow().catch((err) => console.error('Sync failed', err));
});

// --- Fresh start ---
//
// A new week, a new month or coming back after a break are natural moments
// to begin again (the "fresh start effect"). One line on the practice page
// says so, with the weekly goal; it never mentions a broken streak.

const freshEl = $('fresh-start');
/** What the line says: a fresh start, or that now is a planned practice time. */
let fresh: FreshStart | 'plan' | null = null;

function renderFreshStart(): void {
  if (!fresh) return;
  const plan = loadPlan();
  $('fresh-start-text').textContent = fresh === 'plan'
    ? plan?.cue ? t('schedule.dueCue', { min: goal.minutes, cue: plan.cue }) : t('schedule.due', { min: goal.minutes })
    : t(`restart.${fresh}`) + ' ' + t('restart.goal', { n: goal.days, min: goal.minutes });
}

function hideFreshStart(): void {
  freshEl.hidden = true;
  fresh = null;
}

async function maybeFreshStart(): Promise<void> {
  const pick = freshStart(await store.latest(), Date.now(), loadFreshSeen());
  if (!pick) return maybePlanned();
  saveFreshSeen(pick.id);
  fresh = pick.reason;
  renderFreshStart();
  freshEl.hidden = false;
}

/** Around a planned practice time, once a day, unless today's goal is already done. */
async function maybePlanned(): Promise<void> {
  const now = Date.now();
  const day = planDue(loadPlan(), now);
  if (day === null || loadPlanSeen() === day || !freshEl.hidden) return;
  const today = dailyActiveMs(sessionSummaries(await store.since(day))).get(day) ?? 0;
  if (today >= goal.minutes * 60_000) return;
  savePlanSeen(day);
  fresh = 'plan';
  renderFreshStart();
  freshEl.hidden = false;
}

// Coming back to an open tab at the planned time counts as opening the app.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && store) maybePlanned().catch((err) => console.error('Failed to check the plan', err));
});

// Touch screens without a mouse are usually phones or tablets: say once that the app is built for a keyboard.
const phoneNote = $('phone-note');
const PHONE_NOTE_KEY = 'typing-trainer.phone-note';
try {
  phoneNote.hidden = !matchMedia('(pointer: coarse) and (hover: none)').matches || localStorage.getItem(PHONE_NOTE_KEY) === 'dismissed';
} catch {
  phoneNote.hidden = true;
}
$('phone-note-close').addEventListener('click', () => {
  phoneNote.hidden = true;
  try { localStorage.setItem(PHONE_NOTE_KEY, 'dismissed'); } catch { /* storage blocked: it only hides for this visit */ }
});

$('fresh-start-close').addEventListener('click', () => {
  hideFreshStart();
  inputEl.focus();
});

// Console access for ad-hoc inspection: `await typingLog.all()`
declare global {
  interface Window {
    typingLog: { all(): Promise<KeystrokeEvent[]>; count(): Promise<number> };
  }
}

Promise.all([KeystrokeStore.open(), withLoadBar(loadCorpus(context.language))]).then(([s]) => {
  store = s;
  window.typingLog = { all: () => s.all(), count: () => s.count() };
  renderLayout();
  renderLanguage();
  renderKeyboards();
  // A browser that practised before the setup existed goes straight to practice.
  if (!loadOnboardedSetting() && !hasAnyCurriculum()) openFirstRun().catch((err) => console.error('Failed to open setup', err));
  else {
    startDrill().catch((err) => console.error('Failed to start drill', err));
    maybeFreshStart().catch((err) => console.error('Failed to check for a fresh start', err));
  }
  if (pendingInvite()) void invitePrompt.show();
  // The landing page's "Sign in" link.
  if (signInLink) openAccount('signin');
  account.init().catch((err) => console.error('Account setup failed', err));
  detectFromBrowser()
    .then(backfillLegacyLog)
    .catch((err) => console.error('Layout detection failed', err));
});
