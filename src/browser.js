// browser.js — browser glue for THIRD MAN.
//
// Owns the match loop, canvas sizing, demo/attract mode, replay, focus
// budget, pause-on-hide, tiny synth audio, and the headless hook
// (window.__thirdMan) the local grader drives.
//
// The match is driven ONLY through the run-level sim API:
//   createRun / startPossession / stepRun / advanceRun / runSnapshot /
//   lastPossessionFrames
// The possession-level API (createPossession / stepPossession) is used
// only for the attract/demo mode, which plays a scripted sequence of
// passes (no carry into contact) so the game reads on first sight.
//
// This module never invents gameplay rules: it assembles the cmd object
// {kick, carry, run, cancelRun} from input and hands it to stepRun once
// per fixed 1/60 s tick. All physics/AI live in the sim.
//
// Demo script (shared with the headless runner in main.ts): the T1 shape
// from the amendment — A passes to B at speed 32, A runs deep to (30,8),
// B passes to C at tau = 3.25 s after the reception, C shoots at (35,0).
// Stage transitions read the ball owner from the live position, never
// from event payload fields, so they survive sim event-shape changes.

import {
  createPossession,
  stepPossession,
  possessionSnapshot,
  createRun,
  startPossession,
  stepRun,
  advanceRun,
  runSnapshot,
  lastPossessionFrames,
  TUNING,
} from './sim.js';
import { createRenderer } from './render.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';

const DT = 1 / 60;
const POSSESSION_TIME = 25;
const FOCUS_BUDGET = 3; // seconds of real time per possession
const FOCUS_SCALE = 0.2;
const SLOW_SCALE = 0.65;
const SETUP_NAMES = ['Give and Go', 'Third Man', 'Switch'];
const ATTACKERS = ['A', 'B', 'C'];
const DEFENDERS = ['D', 'E'];
const VERSION = '1.1.0';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// --- scripted demo driver -------------------------------------------------
// Drives one possession through a per-setup scripted sequence, proven by
// probe against the sim (P1.1, Change 8). Stateless except for its stage;
// the caller feeds it the live possession each tick. Returns a cmd object
// (possibly all-null) for that tick.
//
//   Setup 0 Give and Go + setup 2 Switch — the third-man shape: A passes
//   to B, A runs deep to (30,8) to drag the cover, B passes to C at
//   tau = 3.25 s after the reception, C finishes across the keeper to the
//   far corner (24,0) at speed 32. (The old (35,0) aim went straight at a
//   keeper that had tracked the long pass to 36 and was saved.)
//   Setup 1 Third Man — the late B->C lane is blocked: D presses B tight
//   within ~1.4 s (and sits in the eastward lane), while E needs ~3 s to
//   switch off C, so the textbook pass cannot get through. The demo
//   instead returns early to A (tau = 0.30 s, before D arrives), A carries
//   east to (44,30) — away from D's press, which never engages — and
//   finishes across the keeper to (24,0) at speed 48. The third-man play
//   on setup 1 itself is proven by the T3 fixture (LIVE prefix), not the
//   demo.
export function createDemoScript() {
  let stage = 'pass1';
  let receptionTick = -1;
  let lastKickTick = -1;
  let setup = 0;

  function commandFor(pos) {
    if (!pos || pos.phase !== 'LIVE') return null;
    const tick = pos.tick || 0;
    const owner = pos.ball ? pos.ball.owner : null;
    const players = pos.players || {};
    if (stage === 'pass1') {
      setup = pos.setupIndex || 0;
      if (tick >= 12 && owner === 'A' && players.B) {
        stage = 'waitB';
        lastKickTick = tick;
        return { kick: { x: players.B.x, y: players.B.y, speed: 32 }, carry: null, run: null, cancelRun: false };
      }
      return null;
    }
    if (stage === 'waitB') {
      if (owner === 'B') {
        receptionTick = tick;
        if (setup === 1) { stage = 'waitReturn'; return null; }
        stage = 'waitKick';
        return { kick: null, carry: null, run: { runner: 'A', x: 30, y: 8 }, cancelRun: false };
      }
      if (owner !== 'A' && owner !== 'NONE') { stage = 'done'; return null; }
      return null;
    }
    // Setup 1: return to A early (before D presses B tight), then A
    // carries east (away from D's press) and finishes to (24,0).
    if (stage === 'waitReturn') {
      if (owner !== 'B') { stage = 'done'; return null; }
      if (receptionTick >= 0 && tick - receptionTick >= Math.round(0.30 / DT)) {
        stage = 'waitA';
        lastKickTick = tick;
        return { kick: { x: players.A.x, y: players.A.y, speed: 32 }, carry: null, run: null, cancelRun: false };
      }
      return null;
    }
    if (stage === 'waitA') {
      if (owner === 'A') { stage = 'carryEast'; return null; }
      if (tick - lastKickTick > 2 / DT) stage = 'done';
      return null;
    }
    if (stage === 'carryEast') {
      if (owner !== 'A') { stage = 'done'; return null; }
      const a = players.A;
      if (a && Math.hypot(a.x - 44, a.y - 30) <= 0.5) {
        stage = 'done';
        return { kick: { x: 24, y: 0, speed: 48 }, carry: null, run: null, cancelRun: false };
      }
      return { kick: null, carry: { x: 44, y: 30 }, run: null, cancelRun: false };
    }
    // Setups 0 and 2: the third-man shape.
    if (stage === 'waitKick') {
      if (owner !== 'B') { stage = 'done'; return null; }
      if (receptionTick >= 0 && tick - receptionTick >= Math.round(3.25 / DT)) {
        if (players.C) {
          stage = 'waitC';
          lastKickTick = tick;
          return { kick: { x: players.C.x, y: players.C.y, speed: 32 }, carry: null, run: null, cancelRun: false };
        }
      }
      return null;
    }
    if (stage === 'waitC') {
      if (owner === 'C') {
        stage = 'done';
        return { kick: { x: 24, y: 0, speed: 32 }, carry: null, run: null, cancelRun: false };
      }
      if (tick - lastKickTick > 2 / DT) stage = 'done';
      return null;
    }
    return null;
  }

  function reset() {
    stage = 'pass1';
    receptionTick = -1;
    lastKickTick = -1;
    setup = 0;
  }

  return { commandFor, reset };
}

// --- tiny synth audio (optional, starts only after a gesture) -------------
function createAudio() {
  let ctx = null;
  let muted = false;
  function ensure() {
    if (!ctx) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) ctx = new AC();
      } catch (err) {
        ctx = null;
      }
    }
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  function blip(freq, dur, gain) {
    if (muted) return;
    const ac = ensure();
    if (!ac) return;
    try {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(gain, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
      o.connect(g).connect(ac.destination);
      o.start();
      o.stop(ac.currentTime + dur);
    } catch (err) {
      // Audio is cosmetic; never break the game.
    }
  }
  return {
    kick() { blip(180, 0.08, 0.12); },
    goal() { blip(660, 0.25, 0.15); setTimeout(() => blip(880, 0.3, 0.15), 120); },
    save() { blip(140, 0.12, 0.12); },
    tackle() { blip(90, 0.15, 0.14); },
    setMuted(m) { muted = !!m; },
  };
}

// --- the game ---------------------------------------------------------------
export function startBrowserGame(opts) {
  const canvas = opts.canvas;
  const hudRoot = opts.hudRoot;
  const seed = opts.seed !== undefined ? opts.seed : 0;

  const renderer = createRenderer(canvas);
  const audio = createAudio();
  const reducedMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;

  // --- mutable game state --------------------------------------------------
  let run = null; // run-level object from createRun
  let gameState = 'attract'; // attract | ready | live | waiting | result | replay | paused
  let pausedFrom = null;
  let demoPos = null; // attract-mode possession
  let demoScript = createDemoScript();
  let demoSetup = 0;
  let generation = 0; // bumps each new possession (gesture binding)
  let focusBudget = FOCUS_BUDGET;
  let focusActive = false;
  let slowMode = false;
  let lastPossessionIndex = -1;

  // Commands assembled from input, consumed one tick at a time.
  let pendingKick = null; // {x, y, speed} — one-shot
  let pendingRun = null; // {runner, x, y} — one-shot
  let pendingCancelRun = false; // one-shot
  let carryTarget = null; // {x, y} — persistent until arrival / owner change
  let lastCarryOwner = null;
  let activeRun = null; // {runner, x, y} — confirmed, for the renderer
  let aimPreview = null; // {x0,y0,x1,y1,speed} — kick drag / charge
  let flash = null; // {kind, x, y, until}
  let lastBallOwner = null;

  // Replay state.
  let replayFrames = [];
  let replayIndex = 0;
  let replayPlaying = true;

  // Deterministic action log: every issued command + every sim event.
  const log = [];
  function logCmd(tick, cmd) {
    if (cmd.kick || cmd.run || cmd.cancelRun || cmd.carry) {
      log.push({ tick, kind: 'cmd', kick: cmd.kick || null, carry: cmd.carry || null, run: cmd.run || null, cancelRun: !!cmd.cancelRun });
    }
  }
  function logEvents(tick, events) {
    for (const e of events || []) {
      log.push({ tick, kind: 'event', type: e.type, time: e.time, ...pickEventFields(e) });
    }
  }
  function pickEventFields(e) {
    const out = {};
    for (const k of ['player', 'receiver', 'from', 'to', 'mark', 'oldMark', 'newMark', 'runner', 'reason', 'scored']) {
      if (e[k] !== undefined) out[k] = e[k];
    }
    return out;
  }

  // --- HUD ------------------------------------------------------------------
  const hud = createHud(hudRoot, {
    onStartRun: () => startMatch('run'),
    onStartPractice: () => startMatch('practice'),
    onNext: () => nextPossession(),
    onRetry: () => startMatch(run ? run.mode : 'run'),
    onRestart: () => startMatch('run'),
    onPause: () => togglePause(),
    onResume: () => togglePause(),
    onToggleFocus: () => toggleFocus(),
    onCancelRun: () => cancelRun(),
    onModeBall: () => input.clearSelectionOnly(),
    onSelectRunner: (id) => {
      if (id) input.selectRunner(id);
      else input.clearSelectionOnly();
    },
    onReplay: () => enterReplay(),
    onExitReplay: () => exitReplay(),
    onReplayPause: (playing) => { replayPlaying = playing; },
    onToggleSlow: (on) => { slowMode = !!on; },
    onToggleMute: (on) => { audio.setMuted(on); },
    onHelpClose: () => {},
  });

  // --- input ----------------------------------------------------------------
  function currentSnapshot() {
    if (gameState === 'attract' || gameState === 'ready') {
      return demoPos ? possessionSnapshot(demoPos) : null;
    }
    if (run && run.current) return possessionSnapshot(run.current);
    return null;
  }

  const input = createInput(canvas, {
    getSnapshot: currentSnapshot,
    getPhase: () => (gameState === 'live' ? 'LIVE' : gameState.toUpperCase()),
    getGeneration: () => generation,
    getOwner: () => {
      const snap = currentSnapshot();
      return snap && snap.ball ? snap.ball.owner : null;
    },
    onCarry: (x, y) => {
      carryTarget = { x, y };
      lastCarryOwner = currentSnapshot()?.ball?.owner || null;
    },
    onKick: (x, y, speed) => {
      pendingKick = { x, y, speed };
      carryTarget = null;
      audio.kick();
    },
    onRun: (runner, x, y) => {
      pendingRun = { runner, x, y };
      activeRun = { runner, x, y };
      hud.setActiveRun(runner);
    },
    onCancelRun: () => {
      pendingCancelRun = true;
      activeRun = null;
      carryTarget = null;
      hud.setActiveRun(null);
    },
    onSelectRunner: (id) => {
      hud.setMode(id ? 'RUN' : 'BALL', id);
    },
    onModeChange: (mode) => {
      hud.setMode(mode, input.state.selectedRunner);
    },
    onToggleFocus: () => toggleFocus(),
    onPauseToggle: () => togglePause(),
    onAmbiguous: (options, resolve) => hud.showChooser(options, resolve),
    onAnyInput: () => {
      if (gameState === 'attract') {
        gameState = 'ready';
        hud.showReady();
      }
    },
    onCharge: (aim) => { aimPreview = aim; },
  }, {
    toLogical: (cx, cy) => renderer.toLogical(cx, cy),
    pxPerUnit: () => renderer.pxPerUnit(),
  });

  // --- focus / pause ---------------------------------------------------------
  function toggleFocus() {
    if (gameState !== 'live') return;
    if (!focusActive && focusBudget <= 0) {
      hud.message('Focus spent — 3 s per attack', 'warn');
      return;
    }
    focusActive = !focusActive;
    hud.setFocus(focusBudget, focusActive);
  }

  function timeScale() {
    if (focusActive) return FOCUS_SCALE;
    if (slowMode) return SLOW_SCALE;
    return 1;
  }

  function togglePause() {
    if (gameState === 'live') {
      pausedFrom = 'live';
      gameState = 'paused';
      hud.setPaused(true);
      hud.message('Paused — P or Resume to continue', 'info', 4000);
    } else if (gameState === 'paused') {
      gameState = pausedFrom || 'live';
      pausedFrom = null;
      hud.setPaused(false);
    }
  }

  function cancelRun() {
    pendingCancelRun = true;
    activeRun = null;
    carryTarget = null;
    hud.setActiveRun(null);
    input.clearSelectionOnly();
  }

  // --- match flow -------------------------------------------------------------
  function startMatch(mode) {
    run = createRun(mode, seed);
    gameState = 'ready';
    generation += 1;
    focusBudget = FOCUS_BUDGET;
    focusActive = false;
    activeRun = null;
    carryTarget = null;
    pendingKick = pendingRun = null;
    pendingCancelRun = false;
    log.length = 0;
    hud.hideResult();
    hud.hideInterstitial();
    hud.showReplayBar(false);
    hud.setPaused(false);
    hud.setFocus(focusBudget, false);
    hud.setActiveRun(null);
    hud.setMode('BALL', null);
    startPossession(run);
    lastPossessionIndex = 0;
    gameState = 'live';
    hud.hideReady();
    hud.message(mode === 'practice' ? 'Practice — no score, just the shape' : 'Attack 1 — move the runner, open the pass', 'info', 3500);
    canvas.focus();
  }

  function nextPossession() {
    if (!run) return;
    const advanced = advanceRun(run);
    const snap = runSnapshot(run);
    hud.hideInterstitial();
    if (snap.phase === 'RESULT' || !advanced) {
      showResult();
      return;
    }
    if (!snap.current) startPossession(run);
    generation += 1;
    focusBudget = FOCUS_BUDGET;
    focusActive = false;
    activeRun = null;
    carryTarget = null;
    pendingKick = pendingRun = null;
    pendingCancelRun = false;
    lastPossessionIndex = snap.possessionIndex;
    hud.setFocus(focusBudget, false);
    hud.setActiveRun(null);
    gameState = 'live';
    canvas.focus();
  }

  function showResult() {
    gameState = 'result';
    const snap = runSnapshot(run);
    const goals = snap.goals;
    const won = goals >= 2;
    const perfect = goals === 3;
    hud.showResult({ goals, won, perfect, mode: snap.mode });
    if (won) audio.goal();
  }

  function onPossessionEnd() {
    // Capture replay frames BEFORE advancing (the contract's warning).
    replayFrames = lastPossessionFrames(run) || [];
    replayIndex = 0;
    replayPlaying = true;
    const snap = runSnapshot(run);
    const res = snap.results[snap.results.length - 1] || { setupIndex: 0, scored: false, reason: '', time: 0 };
    const last = { ...res, goals: snap.goals };
    gameState = 'waiting';
    focusActive = false;
    hud.setFocus(focusBudget, false);
    hud.showInterstitial(last);
    if (res.scored) audio.goal();
  }

  function enterReplay() {
    if (!replayFrames || replayFrames.length === 0) {
      hud.message('No replay yet — finish an attack first', 'warn');
      return;
    }
    replayIndex = 0;
    replayPlaying = true;
    gameState = 'replay';
    hud.hideInterstitial();
    hud.hideResult();
    hud.showReplayBar(true);
  }

  function exitReplay() {
    hud.showReplayBar(false);
    if (!run) {
      gameState = 'attract';
      return;
    }
    const snap = runSnapshot(run);
    if (snap.phase === 'RESULT') {
      gameState = 'result';
      hud.showResult({ goals: snap.goals, won: snap.goals >= 2, perfect: snap.goals === 3, mode: snap.mode });
    } else {
      gameState = 'waiting';
      const res = snap.results[snap.results.length - 1];
      if (res) hud.showInterstitial({ ...res, goals: snap.goals });
    }
  }

  // --- attract / demo ---------------------------------------------------------
  function startDemo() {
    demoPos = createPossession(demoSetup, seed);
    demoScript.reset();
  }

  function stepDemo() {
    if (!demoPos) startDemo();
    const cmd = demoScript.commandFor(demoPos) || { kick: null, carry: null, run: null, cancelRun: false };
    const events = stepPossession(demoPos, DT, cmd);
    logEvents(demoPos.tick, events);
    if (demoPos.phase !== 'LIVE') {
      demoSetup = (demoSetup + 1) % 3;
      startDemo();
    }
  }

  // --- events -> messages / flashes --------------------------------------------
  function handleEvents(events, snap) {
    if (!events) return;
    for (const e of events) {
      const ball = snap && snap.ball ? snap.ball : null;
      const bx = ball ? ball.x : 30;
      const by = ball ? ball.y : 24;
      if (e.type === 'goal') {
        flash = { kind: 'goal', x: bx, y: 0, until: performance.now() + 900 };
        hud.message('GOAL! The third man did it.', 'goal');
      } else if (e.type === 'save' || e.type === 'catch') {
        flash = { kind: 'save', x: bx, y: by, until: performance.now() + 700 };
        hud.message(e.type === 'catch' ? 'Keeper claims it.' : 'Saved by the keeper!', 'info');
        audio.save();
      } else if (e.type === 'deflection') {
        hud.message('Deflected — loose ball!', 'info');
      } else if (e.type === 'interception') {
        // A tackle (P1.1): defender wins a carried ball. Read the new
        // owner off the snapshot, not the event payload.
        const newOwner = ball ? ball.owner : null;
        const tackled = newOwner && DEFENDERS.includes(newOwner);
        flash = { kind: 'tackle', x: bx, y: by, until: performance.now() + 700 };
        hud.message(tackled ? 'TACKLED — the dribble is gone. Pass before you carry.' : 'Pass intercepted!', 'bad');
        if (tackled) audio.tackle();
        activeRun = null;
        hud.setActiveRun(null);
      } else if (e.type === 'post') {
        hud.message('Off the post!', 'info');
      } else if (e.type === 'mark-change') {
        const to = e.newMark || e.mark || e.to;
        if (to) hud.message(`Cover switches to ${to} — the lane moves with it`, 'info', 1800);
      } else if (e.type === 'run-arrived') {
        activeRun = null;
        hud.setActiveRun(null);
      } else if (e.type === 'possession-end') {
        // handled by the waiting transition below
      }
    }
  }

  // --- per-tick command assembly ------------------------------------------------
  function takeCommand() {
    const cmd = {
      kick: pendingKick,
      carry: null,
      run: pendingRun,
      cancelRun: pendingCancelRun,
    };
    pendingKick = null;
    pendingRun = null;
    pendingCancelRun = false;
    // Carry persists until the carrier arrives, the owner changes, or a
    // kick / run replaces it.
    const snap = run && run.current ? possessionSnapshot(run.current) : null;
    const owner = snap && snap.ball ? snap.ball.owner : null;
    if (owner !== lastCarryOwner) {
      carryTarget = null;
      lastCarryOwner = owner;
    }
    if (carryTarget && owner && ATTACKERS.includes(owner)) {
      const p = snap.players[owner];
      if (p && Math.hypot(p.x - carryTarget.x, p.y - carryTarget.y) < 0.75) {
        carryTarget = null;
      } else {
        cmd.carry = { x: carryTarget.x, y: carryTarget.y };
      }
    }
    return cmd;
  }

  // --- main loop ------------------------------------------------------------------
  let lastNow = performance.now();
  let acc = 0;
  let rafId = 0;

  function frame(now) {
    rafId = requestAnimationFrame(frame);
    const realDt = Math.min(0.1, (now - lastNow) / 1000);
    lastNow = now;

    // Focus budget drains in real time while focus is on.
    if (gameState === 'live' && focusActive) {
      focusBudget = Math.max(0, focusBudget - realDt);
      if (focusBudget <= 0) {
        focusActive = false;
        hud.message('Focus spent', 'warn');
      }
      hud.setFocus(focusBudget, focusActive);
    }

    input.pollHeldKeys();

    if (gameState === 'live' && run) {
      acc += realDt * timeScale();
      let steps = 0;
      while (acc >= DT && steps < 5) {
        acc -= DT;
        steps += 1;
        const cmd = takeCommand();
        const tick = run.current ? run.current.tick : 0;
        logCmd(tick, cmd);
        const events = stepRun(run, DT, cmd);
        logEvents(tick, events);
        const snap = runSnapshot(run);
        handleEvents(events, snap.current);
        if (snap.waiting) {
          onPossessionEnd();
          acc = 0;
          break;
        }
        if (snap.possessionIndex !== lastPossessionIndex) {
          lastPossessionIndex = snap.possessionIndex;
        }
      }
      if (steps === 5) acc = 0; // bounded catch-up: never spiral after background
    } else if (gameState === 'attract' || gameState === 'ready') {
      acc += realDt;
      let steps = 0;
      while (acc >= DT && steps < 5) {
        acc -= DT;
        steps += 1;
        stepDemo();
      }
      if (steps === 5) acc = 0;
    } else if (gameState === 'replay') {
      if (replayPlaying && replayFrames.length > 0) {
        replayIndex = Math.min(replayFrames.length - 1, replayIndex + 1);
      }
    }

    render(now);
  }

  function render(now) {
    const ui = {
      now,
      reducedMotion,
      mode: input.state.mode,
      selectedRunner: input.state.selectedRunner,
      activeRun,
      runPreview: input.runPreview,
      aim: aimPreview,
      carryTarget,
      flash,
      focus: focusActive,
      showLanes: true,
    };
    if (gameState === 'replay') {
      const frameData = replayFrames[replayIndex] || null;
      renderer.render({ frame: frameData, ui });
      const snap = runSnapshot(run);
      hud.update(snap, { focusBudget, focusActive });
      return;
    }
    let snap = null;
    if (gameState === 'attract' || gameState === 'ready') {
      snap = demoPos ? possessionSnapshot(demoPos) : null;
    } else if (run && run.current) {
      snap = possessionSnapshot(run.current);
    }
    // Track owner changes for the carry guard + tackle flash position.
    if (snap && snap.ball) lastBallOwner = snap.ball.owner;
    renderer.render({ snap, ui });
    if (run) {
      hud.update(runSnapshot(run), { focusBudget, focusActive });
    } else if (snap) {
      hud.update(
        { mode: 'run', phase: 'READY', waiting: false, possessionIndex: demoSetup, goals: 0, results: [], current: snap },
        { focusBudget, focusActive },
      );
    }
  }

  // --- sizing ----------------------------------------------------------------------
  function resize() {
    const wrap = canvas.parentElement;
    const w = wrap ? wrap.clientWidth : window.innerWidth;
    const h = wrap ? wrap.clientHeight : window.innerHeight;
    renderer.resize(w, h, window.devicePixelRatio || 1);
  }

  function onResize() {
    resize();
  }
  function onVisibility() {
    if (document.hidden && gameState === 'live') togglePause();
  }
  function onOrientation() {
    if (gameState === 'live') togglePause();
  }

  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onOrientation);
  document.addEventListener('visibilitychange', onVisibility);

  resize();
  startDemo();
  hud.showReady();
  hud.setFocus(focusBudget, false);
  hud.setMode('BALL', null);
  rafId = requestAnimationFrame(frame);

  // --- headless hook -----------------------------------------------------------
  // Stable, deterministic handle for the local grader: it can load the
  // page, start a run, step it with scripted commands, and read the log.
  // No wall-clock, no unseeded randomness in here — the log order is the
  // order commands and events happened.
  const thirdMan = {
    version: VERSION,
    tuning: TUNING,
    get run() { return run; },
    get state() { return gameState; },
    get log() { return log; },
    get focusBudget() { return focusBudget; },
    snapshot() { return run ? runSnapshot(run) : null; },
    possessionSnapshot() { return currentSnapshot(); },
    start(mode) {
      startMatch(mode || 'run');
      return runSnapshot(run);
    },
    // Step the live run once with a scripted cmd (headless driving).
    step(cmd) {
      if (!run || gameState !== 'live') return [];
      const c = {
        kick: (cmd && cmd.kick) || null,
        carry: (cmd && cmd.carry) || null,
        run: (cmd && cmd.run) || null,
        cancelRun: !!(cmd && cmd.cancelRun),
      };
      const tick = run.current ? run.current.tick : 0;
      logCmd(tick, c);
      const events = stepRun(run, DT, c);
      logEvents(tick, events);
      if (runSnapshot(run).waiting) onPossessionEnd();
      return events;
    },
    advance() {
      nextPossession();
      return runSnapshot(run);
    },
    frames() { return lastPossessionFrames(run); },
    issue(cmd) {
      // Queue a command for the next live tick (kick / run / carry).
      if (cmd && cmd.kick) pendingKick = cmd.kick;
      if (cmd && cmd.run) {
        pendingRun = cmd.run;
        activeRun = { runner: cmd.run.runner, x: cmd.run.x, y: cmd.run.y };
      }
      if (cmd && cmd.carry) carryTarget = cmd.carry;
      if (cmd && cmd.cancelRun) pendingCancelRun = true;
    },
    demoScript: createDemoScript,
  };
  window.__thirdMan = thirdMan;

  function destroy() {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', onOrientation);
    document.removeEventListener('visibilitychange', onVisibility);
    input.destroy();
    if (window.__thirdMan === thirdMan) delete window.__thirdMan;
  }

  return { destroy, thirdMan, hud, input, renderer };
}
