// hud.js — DOM HUD for THIRD MAN.
//
// Thin glass top bar (Attack n/3 · Goals · setup · clock), a bottom control
// bar (BALL / RUN selection / FOCUS budget / CANCEL / PAUSE / HELP), a
// message banner, and the READY / interstitial / RESULT / REPLAY overlays.
// All buttons are >= 44 CSS px. The HUD never touches the sim; it only
// reports user intent through callbacks and reflects snapshots it is given.
//
// Callbacks (all optional):
//   onStartRun(), onStartPractice(), onNext(), onRetry(), onRestart(),
//   onPause(), onResume(), onToggleFocus(), onCancelRun(),
//   onModeBall(), onSelectRunner(id), onReplay(), onExitReplay(),
//   onToggleSlow(), onToggleMute(), onHelpClose()

const SETUP_NAMES = ['Give and Go', 'Third Man', 'Switch'];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = text;
  return n;
}

export function createHud(root, cb) {
  const callbacks = cb || {};

  // --- top bar -----------------------------------------------------------
  const top = el('div', 'hud-top glass');
  const attackEl = el('span', 'hud-stat', 'Attack 1/3');
  const goalsEl = el('span', 'hud-stat hud-goals', 'Goals 0/2');
  const setupEl = el('span', 'hud-stat hud-setup', 'Give and Go');
  const clockEl = el('span', 'hud-stat hud-clock', '25.0s');
  const modeEl = el('span', 'hud-stat hud-mode', 'BALL');
  top.append(attackEl, goalsEl, setupEl, clockEl, modeEl);

  const msgEl = el('div', 'hud-msg');
  msgEl.setAttribute('role', 'status');
  msgEl.setAttribute('aria-live', 'polite');

  // --- bottom controls ---------------------------------------------------
  const bottom = el('div', 'hud-bottom glass');
  const ballBtn = el('button', 'hud-btn hud-btn-ball', 'BALL');
  ballBtn.type = 'button';
  ballBtn.title = 'Ball mode — drag the ball to kick, tap space to carry (B)';
  const runGroup = el('div', 'hud-run-group');
  runGroup.setAttribute('role', 'group');
  runGroup.setAttribute('aria-label', 'Choose runner');
  const runLabel = el('span', 'hud-run-label', 'RUN');
  const runBtns = {};
  for (const id of ['A', 'B', 'C']) {
    const b = el('button', 'hud-btn hud-btn-run', id);
    b.type = 'button';
    b.title = `Select ${id} as the runner, then tap a spot to run to`;
    b.addEventListener('click', () => callbacks.onSelectRunner && callbacks.onSelectRunner(id));
    runBtns[id] = b;
    runGroup.append(b);
  }
  runGroup.prepend(runLabel);
  const focusBtn = el('button', 'hud-btn hud-btn-focus', 'FOCUS');
  focusBtn.type = 'button';
  focusBtn.title = 'Slow everything to 0.2× — 3 s per attack (F)';
  const focusBar = el('span', 'hud-focus-bar');
  const focusFill = el('span', 'hud-focus-fill');
  focusBar.append(focusFill);
  focusBtn.append(focusBar);
  const cancelBtn = el('button', 'hud-btn', 'CANCEL RUN');
  cancelBtn.type = 'button';
  cancelBtn.title = 'Stop the active run (Esc)';
  const pauseBtn = el('button', 'hud-btn', 'PAUSE');
  pauseBtn.type = 'button';
  pauseBtn.title = 'Pause (P)';
  const helpBtn = el('button', 'hud-btn hud-btn-help', '?');
  helpBtn.type = 'button';
  helpBtn.title = 'How to play';
  helpBtn.setAttribute('aria-label', 'How to play');

  ballBtn.addEventListener('click', () => callbacks.onModeBall && callbacks.onModeBall());
  focusBtn.addEventListener('click', () => callbacks.onToggleFocus && callbacks.onToggleFocus());
  cancelBtn.addEventListener('click', () => callbacks.onCancelRun && callbacks.onCancelRun());
  pauseBtn.addEventListener('click', () => callbacks.onPause && callbacks.onPause());
  helpBtn.addEventListener('click', () => showHelp(true));

  bottom.append(ballBtn, runGroup, focusBtn, cancelBtn, pauseBtn, helpBtn);

  // --- chooser (overlap tap: ball vs runner) ------------------------------
  const chooser = el('div', 'hud-chooser hidden');
  chooser.setAttribute('role', 'dialog');
  chooser.setAttribute('aria-label', 'Choose what you tapped');

  // --- overlays -----------------------------------------------------------
  function overlay(id) {
    const o = el('div', 'hud-overlay hidden');
    o.id = id;
    return o;
  }

  // READY — the first frame. One line of rules, then Start.
  const ready = overlay('hud-ready');
  ready.innerHTML = `
    <div class="hud-panel glass-strong">
      <h1 class="hud-title">THIRD MAN</h1>
      <p class="hud-subtitle">Move the runner. Open the pass.</p>
      <p class="hud-rules">3 attacks. Score twice to win. No offside.</p>
      <p class="hud-how">Drag the ball to pass or shoot. Tap a teammate,
        then tap a spot, to send them on a run — the cover follows the
        runner and the third-man pass opens up. Dribbling into a defender
        gets you tackled; shielding the ball is safe.</p>
      <div class="hud-row">
        <button class="hud-btn hud-btn-primary" data-act="start" type="button">START RUN</button>
        <button class="hud-btn" data-act="practice" type="button">PRACTICE</button>
      </div>
      <div class="hud-row hud-row-small">
        <label class="hud-check"><input type="checkbox" data-act="slow"> Slow mode (0.65×, for learning)</label>
        <label class="hud-check"><input type="checkbox" data-act="mute"> Mute</label>
      </div>
      <p class="hud-keys">Keys: R runner · B ball · Space hold to shoot · F focus · P pause · Esc cancel</p>
    </div>`;

  // Interstitial between possessions.
  const inter = overlay('hud-inter');
  inter.innerHTML = `
    <div class="hud-panel glass-strong">
      <h2 class="hud-panel-title" data-slot="title">Attack 1 over</h2>
      <p class="hud-panel-text" data-slot="text"></p>
      <p class="hud-panel-score" data-slot="score"></p>
      <div class="hud-row">
        <button class="hud-btn hud-btn-primary" data-act="next" type="button">NEXT ATTACK</button>
        <button class="hud-btn" data-act="replay" type="button">REPLAY</button>
      </div>
    </div>`;

  // Final result.
  const result = overlay('hud-result');
  result.innerHTML = `
    <div class="hud-panel glass-strong">
      <h2 class="hud-panel-title" data-slot="title">You win</h2>
      <p class="hud-panel-text" data-slot="text"></p>
      <div class="hud-row">
        <button class="hud-btn hud-btn-primary" data-act="retry" type="button">RETRY RUN</button>
        <button class="hud-btn" data-act="replay" type="button">REPLAY LAST GOAL</button>
      </div>
    </div>`;

  // Replay bar.
  const replayBar = el('div', 'hud-replay hidden');
  replayBar.innerHTML = `
    <span class="hud-replay-label">REPLAY</span>
    <button class="hud-btn" data-act="playpause" type="button">Pause</button>
    <button class="hud-btn hud-btn-primary" data-act="exit" type="button">BACK TO GAME</button>`;

  // Help sheet.
  const help = overlay('hud-help');
  help.innerHTML = `
    <div class="hud-panel glass-strong">
      <h2 class="hud-panel-title">How to play</h2>
      <p class="hud-panel-text">
        You attack the goal at the top. Three attackers (coral A/B/C) against
        two defenders (blue D/E) and a keeper (K, gold ring).</p>
      <ul class="hud-list">
        <li><b>Carry:</b> tap empty space — the ball carrier runs there.</li>
        <li><b>Pass / shoot:</b> drag the ball toward a target and release.
          Longer drag = harder kick.</li>
        <li><b>Third-man run:</b> tap a teammate, then tap a spot. They run;
          the cover (E) follows them and a new passing lane opens.</li>
        <li><b>Tackle:</b> dribbling into a defender loses the ball. A
          standing carrier shielding it cannot be tackled — pass instead.</li>
        <li><b>Keeper:</b> holds its line and tracks the ball. Shoot across
          it, or drag it out of position with a switch of play.</li>
        <li><b>Focus (F):</b> 3 seconds of 0.2× slow motion per attack.</li>
      </ul>
      <p class="hud-keys">R cycle runner · B ball mode · Space hold to shoot ·
        F focus · P pause · Esc cancel, then pause</p>
      <div class="hud-row">
        <button class="hud-btn hud-btn-primary" data-act="close" type="button">GOT IT</button>
      </div>
    </div>`;

  root.append(top, msgEl, bottom, chooser, ready, inter, result, replayBar, help);

  // --- wiring -------------------------------------------------------------
  function bindAct(container, map) {
    container.querySelectorAll('[data-act]').forEach((b) => {
      b.addEventListener('click', () => {
        const fn = map[b.dataset.act];
        if (fn) fn(b);
      });
    });
  }
  bindAct(ready, {
    start: () => callbacks.onStartRun && callbacks.onStartRun(),
    practice: () => callbacks.onStartPractice && callbacks.onStartPractice(),
    slow: (b) => callbacks.onToggleSlow && callbacks.onToggleSlow(b.checked),
    mute: (b) => callbacks.onToggleMute && callbacks.onToggleMute(b.checked),
  });
  bindAct(inter, {
    next: () => callbacks.onNext && callbacks.onNext(),
    replay: () => callbacks.onReplay && callbacks.onReplay(),
  });
  bindAct(result, {
    retry: () => callbacks.onRetry && callbacks.onRetry(),
    replay: () => callbacks.onReplay && callbacks.onReplay(),
  });
  bindAct(replayBar, {
    playpause: (b) => {
      const playing = b.textContent === 'Pause';
      b.textContent = playing ? 'Play' : 'Pause';
      if (callbacks.onReplayPause) callbacks.onReplayPause(!playing);
    },
    exit: () => callbacks.onExitReplay && callbacks.onExitReplay(),
  });
  bindAct(help, { close: () => showHelp(false) });

  let msgTimer = null;
  let focusBudget = 3;
  let focusActive = false;
  let currentMode = 'BALL';
  let currentRunner = null;
  let activeRunRunner = null;

  function showHelp(show) {
    help.classList.toggle('hidden', !show);
    if (show) help.querySelector('button').focus();
  }

  function message(text, kind, ms) {
    msgEl.textContent = text;
    msgEl.className = `hud-msg${kind ? ` hud-msg-${kind}` : ''} hud-msg-show`;
    if (msgTimer) clearTimeout(msgTimer);
    msgTimer = setTimeout(() => {
      msgEl.classList.remove('hud-msg-show');
    }, ms || 2200);
  }

  function setFocus(budget, active) {
    focusBudget = budget;
    focusActive = active;
    focusFill.style.width = `${Math.max(0, Math.min(1, budget / 3)) * 100}%`;
    focusBtn.classList.toggle('hud-btn-active', active);
    focusBtn.setAttribute('aria-pressed', String(active));
  }

  function setMode(mode, runner) {
    currentMode = mode;
    currentRunner = runner || null;
    const ownerLabel = mode === 'RUN' && runner ? `RUN ${runner}` : 'BALL';
    modeEl.textContent = ownerLabel;
    ballBtn.classList.toggle('hud-btn-active', mode === 'BALL');
    for (const id of ['A', 'B', 'C']) {
      runBtns[id].classList.toggle('hud-btn-active', mode === 'RUN' && runner === id);
    }
  }

  function setActiveRun(runner) {
    activeRunRunner = runner || null;
    cancelBtn.disabled = !activeRunRunner;
    cancelBtn.classList.toggle('hud-btn-active', !!activeRunRunner);
    if (activeRunRunner) {
      modeEl.textContent = `RUN ACTIVE ${activeRunRunner}`;
    } else if (currentMode === 'BALL') {
      modeEl.textContent = 'BALL';
    }
  }

  // snap: runSnapshot(run). ui: {focusBudget, focusActive}
  function update(snap, ui) {
    if (!snap) return;
    const total = snap.mode === 'practice' ? 1 : 3;
    const attackNo = Math.min(snap.possessionIndex + 1, total);
    attackEl.textContent = `Attack ${attackNo}/${total}`;
    goalsEl.textContent = `Goals ${snap.goals}/${snap.mode === 'practice' ? 1 : 2}`;
    const setupIndex = snap.current && snap.current.setupIndex !== undefined
      ? snap.current.setupIndex
      : (snap.results.length > 0 ? snap.results[snap.results.length - 1].setupIndex : 0);
    const name = SETUP_NAMES[setupIndex] || SETUP_NAMES[0];
    setupEl.textContent = name;
    const cur = snap.current;
    if (cur && cur.phase === 'LIVE') {
      const remain = Math.max(0, 25 - (cur.time || 0));
      clockEl.textContent = `${remain.toFixed(1)}s`;
      clockEl.classList.toggle('hud-clock-low', remain <= 5);
    } else if (cur) {
      clockEl.textContent = cur.phase === 'GOAL' ? 'GOAL!' : '0.0s';
    }
    if (ui) setFocus(ui.focusBudget !== undefined ? ui.focusBudget : focusBudget, !!ui.focusActive);
  }

  function showReady() {
    ready.classList.remove('hidden');
    inter.classList.add('hidden');
    result.classList.add('hidden');
    replayBar.classList.add('hidden');
    const start = ready.querySelector('[data-act="start"]');
    if (start) start.focus();
  }
  function hideReady() {
    ready.classList.add('hidden');
  }
  function showInterstitial(res) {
    // res: {setupIndex, scored, reason, time, goals, total}
    const title = inter.querySelector('[data-slot="title"]');
    const text = inter.querySelector('[data-slot="text"]');
    const score = inter.querySelector('[data-slot="score"]');
    title.textContent = res.scored ? 'GOAL!' : 'Attack over';
    text.textContent = res.scored
      ? `You scored on “${SETUP_NAMES[res.setupIndex] || ''}” with ${(res.time || 0).toFixed(1)}s on the clock.`
      : `No goal on “${SETUP_NAMES[res.setupIndex] || ''}” — ${res.reason || 'attack over'}.`;
    score.textContent = `Goals ${res.goals} of 2 needed · ${res.goals >= 2 ? 'win secured' : `${2 - res.goals} more to win`}`;
    inter.classList.remove('hidden');
    const next = inter.querySelector('[data-act="next"]');
    if (next) next.focus();
  }
  function hideInterstitial() {
    inter.classList.add('hidden');
  }
  function showResult(summary) {
    // summary: {goals, won, perfect, mode}
    const title = result.querySelector('[data-slot="title"]');
    const text = result.querySelector('[data-slot="text"]');
    if (summary.mode === 'practice') {
      title.textContent = summary.goals > 0 ? 'Practice goal!' : 'Practice over';
      text.textContent = summary.goals > 0
        ? 'That is the shape — now take it into a run.'
        : 'No goal this time. Try the run: tap a teammate, then tap a spot.';
    } else if (summary.perfect) {
      title.textContent = 'PERFECT RUN — 3/3!';
      text.textContent = 'Three attacks, three goals. Flawless.';
    } else if (summary.won) {
      title.textContent = 'YOU WIN — 2 goals!';
      text.textContent = `You scored ${summary.goals} of 3. The third man did the work.`;
    } else {
      title.textContent = 'You lose — not enough goals';
      text.textContent = `You scored ${summary.goals} of 3. Two goals win. Run it back.`;
    }
    result.classList.remove('hidden');
    const retry = result.querySelector('[data-act="retry"]');
    if (retry) retry.focus();
  }
  function hideResult() {
    result.classList.add('hidden');
  }
  function showReplayBar(show) {
    replayBar.classList.toggle('hidden', !show);
    if (show) {
      const pp = replayBar.querySelector('[data-act="playpause"]');
      if (pp) pp.textContent = 'Pause';
    }
  }

  function showChooser(options, resolve) {
    // options: [{kind:'ball'|'runner', id}]
    chooser.innerHTML = '';
    const label = el('span', 'hud-chooser-label', 'You tapped:');
    chooser.append(label);
    for (const opt of options) {
      const b = el('button', 'hud-btn hud-btn-chooser', opt.kind === 'ball' ? 'BALL' : `RUN ${opt.id}`);
      b.type = 'button';
      b.addEventListener('click', () => {
        chooser.classList.add('hidden');
        resolve(opt);
      });
      chooser.append(b);
    }
    const cancel = el('button', 'hud-btn', '✕');
    cancel.type = 'button';
    cancel.setAttribute('aria-label', 'Dismiss');
    cancel.addEventListener('click', () => {
      chooser.classList.add('hidden');
      resolve(null);
    });
    chooser.append(cancel);
    chooser.classList.remove('hidden');
  }

  function setPaused(paused) {
    pauseBtn.textContent = paused ? 'RESUME' : 'PAUSE';
    pauseBtn.classList.toggle('hud-btn-active', paused);
  }

  cancelBtn.disabled = true;

  return {
    update,
    message,
    setFocus,
    setMode,
    setActiveRun,
    showReady,
    hideReady,
    showInterstitial,
    hideInterstitial,
    showResult,
    hideResult,
    showReplayBar,
    showChooser,
    showHelp,
    setPaused,
  };
}
