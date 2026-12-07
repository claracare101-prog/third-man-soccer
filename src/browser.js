// THIRD MAN — browser bootstrap: wires sim + render + input + hud.
//
// Fixed-step loop (dt = 1/60 sim-seconds, scaled by timeScale), max 5 steps
// per frame so returning from the background never fast-forwards dozens of
// seconds. Auto-pause on hidden / orientation change; resume is explicit.
// Reload starts a fresh READY screen — no old score or ball is kept.
// Local persistence is only: best goals, mute, slow, help-seen (schema
// versioned, validated, storage failure still leaves the game playable).

import {
  createRun,
  createPossession,
  possessionSnapshot,
  stepRun,
  advanceRun,
  runSnapshot,
} from './sim.js';
import { createRenderer, frameToSnapshot } from './render.js';
import { createInputMachine } from './input.js';
import { createHud } from './hud.js';

const STEP = 1 / 60;
const MAX_STEPS = 5;
const FOCUS_BUDGET = 3.0;
const FOCUS_SCALE = 0.20;
const SLOW_SCALE = 0.65;
const STORE_KEY = 'third-man-v1';

const REASON_LABEL = Object.freeze({
  goal: 'GOAL',
  out: 'Out of bounds',
  'opponent-control': 'Lost possession',
  timeout: 'Time up',
});

const PAUSE_REASONS = Object.freeze({
  manual: 'Take a breath.',
  hidden: 'The tab was hidden — tap Resume to continue.',
  orientation: 'Orientation changed — tap Resume to continue.',
});

function reasonLabel(reason) {
  return REASON_LABEL[reason] || reason || '—';
}

function el(id) { return document.getElementById(id); }

// ---- element map (ids must match index.html) ----

const els = {
  stage: el('stage'),
  canvas: el('game'),
  toast: el('toast'),
  chooser: el('chooser'),
  chooserRow: el('chooser-row'),
  chooserCancel: el('chooser-cancel'),
  attackLabel: el('attack-label'),
  setupLabel: el('setup-label'),
  goalsValue: el('goals-value'),
  timerValue: el('timer-value'),
  focusChip: el('focus-chip'),
  focusValue: el('focus-value'),
  focusFill: el('focus-fill'),
  btnMute: el('btn-mute'),
  screen_ready: el('screen-ready'),
  screen_next: el('screen-next'),
  screen_result: el('screen-result'),
  screen_paused: el('screen-paused'),
  screen_help: el('screen-help'),
  bestLine: el('best-line'),
  btnStart: el('btn-start'),
  btnPractice: el('btn-practice'),
  btnSlow: el('btn-slow'),
  btnHelp: el('btn-help'),
  btnResetBest: el('btn-reset-best'),
  nextTitle: el('next-title'),
  nextSub: el('next-sub'),
  nextScore: el('next-score'),
  btnNext: el('btn-next'),
  btnNextReplay: el('btn-next-replay'),
  resultTitle: el('result-title'),
  resultSub: el('result-sub'),
  resultList: el('result-list'),
  btnRetry: el('btn-retry'),
  btnResultReplay: el('btn-result-replay'),
  btnMenu: el('btn-menu'),
  pauseReason: el('pause-reason'),
  btnResume: el('btn-resume'),
  btnRestart: el('btn-restart'),
  btnPausedHelp: el('btn-paused-help'),
  btnQuit: el('btn-quit'),
  btnHelpClose: el('btn-help-close'),
  replayBar: el('replay-bar'),
  replayLabel: el('replay-label'),
  btnReplayPlay: el('btn-replay-play'),
  replayScrub: el('replay-scrub'),
  btnReplayExit: el('btn-replay-exit'),
  btnBall: el('btn-ball'),
  btnRunA: el('btn-run-a'),
  btnRunB: el('btn-run-b'),
  btnRunC: el('btn-run-c'),
  btnCancel: el('btn-cancel'),
  btnFocus: el('btn-focus'),
  btnPause: el('btn-pause'),
  modeHint: el('mode-hint'),
};

const canvas = els.canvas;

// ---- persistence (best goals, mute, slow, help-seen only) ----

function loadStore() {
  const d = { version: 1, bestGoals: 0, muted: false, slow: false, helpSeen: false };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return d;
    const p = JSON.parse(raw);
    if (!p || p.version !== 1) return d;
    if (Number.isFinite(p.bestGoals)) d.bestGoals = Math.max(0, Math.min(3, Math.floor(p.bestGoals)));
    if (typeof p.muted === 'boolean') d.muted = p.muted;
    if (typeof p.slow === 'boolean') d.slow = p.slow;
    if (typeof p.helpSeen === 'boolean') d.helpSeen = p.helpSeen;
  } catch {
    // Storage unavailable — the game stays playable.
  }
  return d;
}

const store = loadStore();
let best = store.bestGoals;
let muted = store.muted;
let slow = store.slow;
let helpSeen = store.helpSeen;

function saveStore() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      version: 1, bestGoals: best, muted, slow, helpSeen,
    }));
  } catch {
    // Ignore — the game stays playable without storage.
  }
}

function bestLineText() {
  return best > 0 ? `Best: ${best} goal${best === 1 ? '' : 's'}` : 'Best: — yet';
}

// ---- audio (local WebAudio synth, starts only after a gesture) ----

let audioCtx = null;

function ensureAudio() {
  if (muted) return;
  if (!audioCtx) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = AC ? new AC() : null;
    } catch {
      audioCtx = null;
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
}

function tone(freq, dur, type, gain, delay = 0) {
  if (!audioCtx || muted) return;
  const t0 = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g);
  g.connect(audioCtx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function playSound(name) {
  if (!audioCtx || muted) return;
  if (name === 'kick') { tone(110, 0.12, 'sine', 0.25); tone(65, 0.1, 'sine', 0.2); }
  else if (name === 'post') { tone(740, 0.18, 'triangle', 0.18); }
  else if (name === 'save') { tone(180, 0.12, 'square', 0.12); }
  else if (name === 'goal') {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.14, 'triangle', 0.16, i * 0.09));
  }
}

// ---- state ----

const renderer = createRenderer(canvas);
const machine = createInputMachine();

let screen = 'ready'; // ready | live | next | result | replay
let paused = false;
let helpOpen = false;
let pauseReasonText = PAUSE_REASONS.manual;
let run = null;
let previewPos = null;
let generation = 0;
let lastSnap = null; // last live possession frame (frozen backdrop for RESULT)
let lastReplay = null; // {frames, setupName, result, index}
let lastNextData = null;
let lastResultData = null;
let replay = null; // {frames, setupName, i, playing, label}
let queuedCmd = {};
let flash = null; // {kind, at, x?}
let nowSec = 0;
let prevWaiting = false;
let lastRunEventCount = 0;
let activePointerId = null;

const focus = { active: false, budget: FOCUS_BUDGET };

let reducedMotion = false;
try {
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotion = mq.matches;
  mq.addEventListener('change', (e) => { reducedMotion = e.matches; });
} catch {
  reducedMotion = false;
}

// ---- screens ----

function renderScreens() {
  if (helpOpen) { hud.showScreen('help'); return; }
  if (paused) { hud.showScreen('paused', { reason: pauseReasonText }); return; }
  if (screen === 'ready') { hud.showScreen('ready', { bestLine: bestLineText() }); return; }
  if (screen === 'next') { hud.showScreen('next', lastNextData); return; }
  if (screen === 'result') { hud.showScreen('result', lastResultData); return; }
  hud.showScreen('none');
}

function showNextScreen() {
  const r = run.results[run.results.length - 1];
  const isPractice = run.mode === 'practice';
  const left = isPractice ? 0 : 2 - run.possessionIndex;
  screen = 'next';
  lastNextData = {
    title: r.scored ? 'GOAL!' : `No goal — ${reasonLabel(r.reason)}`,
    sub: `Attack ${run.possessionIndex + 1} · ${r.setupName}`,
    score: isPractice
      ? 'Practice attack over'
      : `Goals ${run.goals} · ${left} attack${left === 1 ? '' : 's'} left`,
    nextLabel: isPractice || run.possessionIndex >= 2 ? 'See result' : 'Next attack',
  };
  renderScreens();
}

function buildResultData() {
  const goals = run.goals;
  const list = run.results.map((r, i) => ({
    index: i + 1, setupName: r.setupName, scored: r.scored, reason: r.reason, time: r.time,
  }));
  let title;
  let sub;
  if (run.mode === 'practice') {
    title = run.results[0] && run.results[0].scored ? 'GOAL IN PRACTICE' : 'NO GOAL — PRACTICE';
    sub = 'Practice does not change your score. Retry any time.';
  } else if (goals >= 3) {
    title = 'PERFECT — 3/3';
    sub = 'Three goals from three attacks. Flawless.';
  } else if (goals >= 2) {
    title = 'YOU WIN';
    sub = `${goals} goals from 3 attacks`;
  } else {
    title = 'YOU LOSE';
    sub = `${goals} goal${goals === 1 ? '' : 's'} from 3 attacks — two needed to win`;
  }
  return { title, sub, list, hasReplay: !!(lastReplay && lastReplay.frames.length > 0) };
}

// ---- run flow ----

function startRun(mode) {
  const seed = (Date.now() & 0xffffffff) >>> 0;
  run = createRun(mode, seed);
  previewPos = null;
  replay = null;
  hud.showReplayBar(false);
  hud.hideChoice();
  generation = 0;
  focus.budget = FOCUS_BUDGET;
  focus.active = false;
  paused = false;
  helpOpen = false;
  screen = 'live';
  prevWaiting = false;
  lastRunEventCount = 0;
  lastSnap = null;
  lastReplay = null;
  queuedCmd = {};
  flash = null;
  machine.cancelAll();
  renderScreens();
  canvas.focus();
}

function toReady() {
  run = null;
  replay = null;
  hud.showReplayBar(false);
  hud.hideChoice();
  screen = 'ready';
  paused = false;
  helpOpen = false;
  previewPos = createPossession(0, (Date.now() & 0xffffffff) >>> 0);
  machine.cancelAll();
  renderScreens();
}

function advance() {
  if (!run || !run.waiting) return;
  advanceRun(run);
  hud.hideChoice();
  if (run.phase === 'RESULT') {
    screen = 'result';
    if (run.mode === 'run' && run.goals > best) {
      best = run.goals;
      saveStore();
    }
    lastResultData = buildResultData();
    renderScreens();
  } else {
    screen = 'live';
    renderScreens();
    canvas.focus();
  }
}

// ---- pause / focus ----

function pause(reason) {
  if (screen !== 'live' || paused) return;
  paused = true;
  machine.cancelAll();
  pauseReasonText = PAUSE_REASONS[reason] || PAUSE_REASONS.manual;
  renderScreens();
}

function resume() {
  if (!paused) return;
  paused = false;
  machine.cancelAll();
  renderScreens();
  canvas.focus();
}

function togglePause() {
  if (screen !== 'live' || replay) return;
  if (paused) resume();
  else pause('manual');
}

function toggleFocus() {
  if (screen !== 'live' || paused || replay) {
    hud.feedback('Focus only works during live play', 'info');
    return;
  }
  if (focus.active) {
    focus.active = false;
    return;
  }
  if (focus.budget <= 0) {
    hud.feedback('Focus budget spent for this attack', 'warn');
    return;
  }
  focus.active = true;
}

function timeScale() {
  if (focus.active) return FOCUS_SCALE;
  return slow ? SLOW_SCALE : 1;
}

// ---- replay (read-only, from recorded frames) ----

function enterReplay() {
  if (!lastReplay || lastReplay.frames.length === 0) {
    hud.feedback('No attack to replay yet', 'info');
    return;
  }
  const r = lastReplay.result;
  replay = {
    frames: lastReplay.frames,
    setupName: lastReplay.setupName,
    i: 0,
    playing: true,
    label: `REPLAY · Attack ${lastReplay.index + 1} — ${r.scored ? 'GOAL' : reasonLabel(r.reason)}`,
  };
  hud.hideChoice();
  machine.cancelAll();
  screen = 'replay';
  renderScreens();
  hud.showReplayBar(true, replay.label, replay.frames.length - 1, 0);
  hud.setReplayPlaying(true);
}

function exitReplay() {
  replay = null;
  hud.showReplayBar(false);
  if (run && run.phase === 'RESULT') screen = 'result';
  else if (run && run.waiting) screen = 'next';
  else if (run) screen = 'live';
  else screen = 'ready';
  renderScreens();
  canvas.focus();
}

// ---- help ----

function openHelp() {
  if (!helpSeen) {
    helpSeen = true;
    saveStore();
  }
  if (screen === 'live' && !paused) pause('manual');
  helpOpen = true;
  renderScreens();
}

function closeHelp() {
  helpOpen = false;
  renderScreens();
  if (screen === 'live' && !paused) canvas.focus();
}

// ---- effects from the input machine ----

function applyEffects(effects) {
  for (const ef of effects || []) {
    if (ef.type === 'command') {
      queuedCmd = { ...queuedCmd, ...ef.cmd };
    } else if (ef.type === 'feedback') {
      hud.feedback(ef.text, ef.kind);
    } else if (ef.type === 'choice') {
      const pt = renderer.toScreen(ef.x, ef.y);
      hud.showChoice(ef.candidates, pt.x, pt.y);
    } else if (ef.type === 'focus-toggle') {
      toggleFocus();
    } else if (ef.type === 'pause-toggle') {
      togglePause();
    }
  }
}

function drainCmd() {
  const c = queuedCmd;
  queuedCmd = {};
  return c;
}

// ---- sim events -> feedback / sound / flash ----

function handleEvents(events) {
  for (const ev of events) {
    if (ev.type === 'kick') {
      playSound('kick');
    } else if (ev.type === 'goal') {
      flash = { kind: 'goal', at: nowSec };
      playSound('goal');
      hud.feedback('GOAL!', 'good');
    } else if (ev.type === 'post') {
      flash = { kind: 'post', at: nowSec, x: ev.x };
      playSound('post');
      hud.feedback('Off the post!', 'info');
    } else if (ev.type === 'save') {
      flash = { kind: 'save', at: nowSec };
      playSound('save');
      hud.feedback('Saved by the keeper!', 'info');
    } else if (ev.type === 'interception') {
      hud.feedback(`Intercepted by ${ev.by}!`, 'warn');
    } else if (ev.type === 'run-arrived') {
      hud.feedback(`${ev.runner} is free!`, 'info');
    } else if (ev.type === 'run-rejected') {
      hud.feedback(`${ev.runner} has the ball — pick another runner`, 'warn');
    } else if (ev.type === 'run-cancelled') {
      hud.feedback('Run cancelled', 'info');
    }
  }
}

// ---- HUD ----

const hud = createHud(els, {
  refocusCanvas: () => canvas.focus(),
  onStartRun: () => startRun('run'),
  onStartPractice: () => startRun('practice'),
  onNext: () => advance(),
  onRetry: () => { if (run) startRun(run.mode); },
  onMenu: () => toReady(),
  onResume: () => resume(),
  onRestart: () => { if (run) startRun(run.mode); },
  onPause: () => togglePause(),
  onBall: () => applyEffects(machine.pressBallButton()),
  onRunner: (id) => applyEffects(machine.pressRunnerButton(id)),
  onCancel: () => applyEffects(machine.pressCancelButton()),
  onFocus: () => applyEffects(machine.pressFocusButton()),
  onHelp: () => openHelp(),
  onHelpClose: () => closeHelp(),
  onReplay: () => enterReplay(),
  onReplayExit: () => exitReplay(),
  onReplayPlayToggle: () => {
    if (!replay) return;
    replay.playing = !replay.playing;
    hud.setReplayPlaying(replay.playing);
  },
  onReplaySeek: (v) => {
    if (!replay) return;
    replay.i = v;
    replay.playing = false;
    hud.setReplayPlaying(false);
  },
  onChoiceCancel: () => machine.dismissChoice(),
  onMute: () => { muted = !muted; saveStore(); },
  onSlow: () => {
    slow = !slow;
    saveStore();
    if (screen === 'live') hud.feedback('Slow applies to the next run', 'info');
  },
  onResetBest: () => { best = 0; saveStore(); hud.feedback('Best score reset', 'info'); },
});

hud.setChoiceHandler((c) => {
  applyEffects(machine.choose(c));
  canvas.focus();
});

// ---- pointer binding (canvas only; HUD taps never reach the pitch) ----

canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  canvas.focus();
  const p = renderer.toLogical(e.clientX, e.clientY);
  const hitR = 26 / renderer.pxPerUnit();
  activePointerId = e.pointerId;
  try { canvas.setPointerCapture(e.pointerId); } catch { /* no capture */ }
  applyEffects(machine.pointerDown({ id: e.pointerId, x: p.x, y: p.y, hitR }));
});

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId !== activePointerId) return;
  if (e.clientX < 0 || e.clientY < 0
    || e.clientX > window.innerWidth || e.clientY > window.innerHeight) {
    applyEffects(machine.pointerCancel({ id: e.pointerId }));
    activePointerId = null;
    return;
  }
  const p = renderer.toLogical(e.clientX, e.clientY);
  applyEffects(machine.pointerMove({ id: e.pointerId, x: p.x, y: p.y }));
});

canvas.addEventListener('pointerup', (e) => {
  if (e.pointerId !== activePointerId) return;
  activePointerId = null;
  const inViewport = e.clientX >= 0 && e.clientY >= 0
    && e.clientX <= window.innerWidth && e.clientY <= window.innerHeight;
  const under = inViewport ? document.elementFromPoint(e.clientX, e.clientY) : null;
  const overHud = !inViewport || (under !== null && under !== canvas);
  const p = renderer.toLogical(e.clientX, e.clientY);
  applyEffects(machine.pointerUp({
    id: e.pointerId, x: p.x, y: p.y, overHud, inViewport,
  }));
});

canvas.addEventListener('pointercancel', (e) => {
  if (e.pointerId !== activePointerId) return;
  activePointerId = null;
  applyEffects(machine.pointerCancel({ id: e.pointerId }));
});

// ---- keyboard binding (game keys only while the canvas is focused) ----

function keyAllowed(key) {
  if (screen !== 'live' || replay || helpOpen) return false;
  if (paused) return key === 'p' || key === 'P' || key === 'Escape';
  return true;
}

window.addEventListener('keydown', (e) => {
  const t = e.target;
  const onControl = !!(t && t.closest && t.closest('button, input, select, textarea, a[href]'));
  if (document.activeElement !== canvas || onControl) return;
  if (!keyAllowed(e.key)) return;
  ensureAudio();
  const effects = machine.keyDown({
    key: e.key, repeat: e.repeat, canvasFocused: true, onControl: false,
  });
  if (effects.length > 0 && [' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
  }
  applyEffects(effects);
});

window.addEventListener('keyup', (e) => {
  if (document.activeElement !== canvas) return;
  if (!keyAllowed(e.key)) return;
  applyEffects(machine.keyUp({ key: e.key }));
});

// ---- lifecycle: resize / orientation / hidden / blur ----

window.addEventListener('resize', () => {
  renderer.resize();
  machine.cancelAll();
});

window.addEventListener('orientationchange', () => {
  renderer.resize();
  machine.cancelAll();
  if (screen === 'live' && !paused && !replay) pause('orientation');
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    machine.cancelAll();
    if (screen === 'live' && !paused && !replay) pause('hidden');
  }
});

window.addEventListener('blur', () => { machine.blur(); });

// ---- main loop ----

function displaySnapshot() {
  if (screen === 'ready' || !run) {
    const ps = previewPos ? possessionSnapshot(previewPos) : null;
    return {
      mode: 'run', phase: 'READY', waiting: false,
      possessionIndex: 0, goals: 0, results: [], current: ps,
    };
  }
  return runSnapshot(run);
}

function buildMachineContext(snap) {
  const cur = snap.current;
  return {
    phase: cur ? cur.phase : snap.phase,
    owner: cur ? cur.ball.owner : 'A',
    generation,
    activeRun: cur ? cur.activeRun : null,
    ball: cur ? cur.ball : { x: 30, y: 34 },
    players: cur ? cur.players : null,
  };
}

let lastT = performance.now();

function frame(t) {
  requestAnimationFrame(frame);
  nowSec = t / 1000;
  const realDt = Math.min(0.1, Math.max(0, (t - lastT) / 1000 || 0));
  lastT = t;

  // Input machine tick: charge clock + held-key carrier movement.
  applyEffects(machine.tick(realDt));

  // Focus budget runs on real time, only while live and unpaused.
  if (focus.active && screen === 'live' && !paused && !replay) {
    focus.budget -= realDt;
    if (focus.budget <= 0) {
      focus.budget = 0;
      focus.active = false;
      hud.feedback('Focus spent', 'info');
    }
  }

  // Fixed-step sim, capped so background time never fast-forwards.
  if (run && screen === 'live' && !paused && !replay) {
    let acc = frame._acc || 0;
    acc += realDt;
    let steps = 0;
    const ts = timeScale();
    while (acc >= STEP && steps < MAX_STEPS) {
      const cmd = steps === 0 ? drainCmd() : {};
      handleEvents(stepRun(run, STEP * ts, cmd));
      acc -= STEP;
      steps += 1;
    }
    if (steps === MAX_STEPS && acc >= STEP) acc = 0;
    frame._acc = acc;
  } else {
    frame._acc = 0;
    queuedCmd = {};
  }

  // Replay playback (read-only scrub through recorded frames).
  if (replay && replay.playing) {
    replay.i += realDt * 60;
    if (replay.i >= replay.frames.length - 1) {
      replay.i = replay.frames.length - 1;
      replay.playing = false;
      hud.setReplayPlaying(false);
    }
    hud.showReplayBar(true, replay.label, replay.frames.length - 1, Math.floor(replay.i));
  }

  const snap = displaySnapshot();

  // New possession? The run-level 'possession-start' event is pushed by
  // startPossession into run.events (stepRun never returns it, so scan the
  // run log instead of watching tick 0 — the first step already moves to
  // tick 1 in the same frame). Reset focus budget, bump generation.
  if (run) {
    const newRunEvents = run.events.slice(lastRunEventCount);
    lastRunEventCount = run.events.length;
    for (const ev of newRunEvents) {
      if (ev.type === 'possession-start') {
        generation += 1;
        focus.budget = FOCUS_BUDGET;
        focus.active = false;
        if (screen === 'live') renderScreens();
      }
    }
  }

  // Possession ended? Capture replay frames BEFORE advancing.
  if (run && snap.waiting && !prevWaiting) {
    prevWaiting = true;
    const frames = run.current ? run.current.frames.slice() : [];
    const result = run.results[run.results.length - 1];
    if (frames.length > 0 && result) {
      lastReplay = { frames, setupName: result.setupName, result, index: run.possessionIndex };
    }
    if (snap.current) lastSnap = snap.current;
    showNextScreen();
  } else if (!snap.waiting) {
    prevWaiting = false;
  }
  if (snap.current) lastSnap = snap.current;

  // Context -> machine -> view -> render + HUD.
  machine.setContext(buildMachineContext(snap));
  const view = machine.getView();
  const drawSnap = replay
    ? frameToSnapshot(replay.frames[Math.floor(replay.i)], replay.setupName)
    : (snap.current || lastSnap);
  renderer.draw(drawSnap, view, {
    now: nowSec, dt: realDt, reducedMotion, flash,
  });
  hud.update(snap, view, {
    focusBudget: focus.budget,
    focusActive: focus.active,
    slow,
    muted,
    bestLine: bestLineText(),
  });
}

// ---- boot: fresh READY screen, no old score or ball ----

renderer.resize();
toReady();
requestAnimationFrame(frame);
