// THIRD MAN — HUD: DOM updates + state derivation. Reads runSnapshot() and
// the input machine view; owns no game logic. Every DOM write is cached, so
// update() can run every animation frame without churning the DOM.

const REASON_LABEL = Object.freeze({
  goal: 'GOAL',
  out: 'Out of bounds',
  'opponent-control': 'Lost possession',
  timeout: 'Time up',
});

function reasonLabel(reason) {
  return REASON_LABEL[reason] || reason || '—';
}

export function createHud(els, cb) {
  const cache = {};
  let toastTimer = null;
  let resetArmTimer = null;
  let restartArmTimer = null;
  let choiceHandler = null;

  function setText(key, el, value) {
    if (cache[key] !== value) {
      cache[key] = value;
      el.textContent = value;
    }
  }

  function setPressed(key, el, pressed) {
    const v = pressed ? 'true' : 'false';
    if (cache[key] !== v) {
      cache[key] = v;
      el.setAttribute('aria-pressed', v);
    }
  }

  function setHidden(key, el, hidden) {
    if (cache[key] !== hidden) {
      cache[key] = hidden;
      el.hidden = hidden;
    }
  }

  // ---- toast feedback ----

  function feedback(text, kind) {
    const el = els.toast;
    el.textContent = text;
    el.className = `toast${kind ? ` ${kind}` : ''}`;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
  }

  // ---- screens ----

  const SCREENS = ['ready', 'next', 'result', 'paused', 'help'];

  function showScreen(name, data) {
    for (const s of SCREENS) {
      setHidden(`screen-${s}`, els[`screen_${s}`], s !== name);
    }
    if (name === 'next' && data) {
      setText('next-title', els.nextTitle, data.title);
      setText('next-sub', els.nextSub, data.sub);
      setText('next-score', els.nextScore, data.score);
      setText('btn-next', els.btnNext, data.nextLabel || 'Next attack');
    }
    if (name === 'result' && data) {
      setText('result-title', els.resultTitle, data.title);
      setText('result-sub', els.resultSub, data.sub);
      const key = JSON.stringify(data.list || []);
      if (cache['result-list'] !== key) {
        cache['result-list'] = key;
        els.resultList.innerHTML = '';
        for (const item of data.list || []) {
          const li = document.createElement('li');
          const left = document.createElement('span');
          left.textContent = `${item.index} · ${item.setupName}`;
          const right = document.createElement('span');
          right.textContent = item.scored ? `GOAL · ${item.time.toFixed(1)}s` : reasonLabel(item.reason);
          right.className = item.scored ? 'res-goal' : 'res-miss';
          li.append(left, right);
          els.resultList.append(li);
        }
      }
      setHidden('btn-result-replay', els.btnResultReplay, !data.hasReplay);
    }
    if (name === 'paused' && data) {
      setText('pause-reason', els.pauseReason, data.reason || 'Take a breath.');
    }
    if (name === 'ready' && data) {
      setText('best-line', els.bestLine, data.bestLine);
    }
  }

  // ---- replay bar ----

  function showReplayBar(show, label, max, value) {
    setHidden('replay-bar', els.replayBar, !show);
    if (!show) return;
    setText('replay-label', els.replayLabel, label);
    if (cache['replay-max'] !== max) {
      cache['replay-max'] = max;
      els.replayScrub.max = String(Math.max(0, max));
    }
    if (document.activeElement !== els.replayScrub) {
      els.replayScrub.value = String(value);
    }
  }

  function setReplayPlaying(playing) {
    setText('btn-replay-play', els.btnReplayPlay, playing ? 'II' : '▶');
    els.btnReplayPlay.setAttribute('aria-label', playing ? 'Pause replay' : 'Play replay');
  }

  // ---- chooser ----

  function showChoice(candidates, px, py) {
    const row = els.chooserRow;
    row.innerHTML = '';
    for (const c of candidates) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn';
      b.textContent = c.kind === 'ball' ? 'BALL' : `RUN ${c.id}`;
      b.addEventListener('click', () => {
        hideChoice();
        if (choiceHandler) choiceHandler(c);
      });
      row.append(b);
    }
    const stage = els.stage;
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    const el = els.chooser;
    el.hidden = false;
    const w = Math.min(260, sw - 24);
    const h = 132;
    el.style.width = `${w}px`;
    el.style.left = `${Math.max(12, Math.min(px - w / 2, sw - w - 12))}px`;
    el.style.top = `${Math.max(12, Math.min(py - 20, sh - h - 12))}px`;
  }

  function hideChoice() {
    els.chooser.hidden = true;
    els.chooserRow.innerHTML = '';
  }

  // ---- per-frame update ----

  function update(snap, view, ui) {
    // Top bar.
    const attack = !snap ? '—'
      : snap.mode === 'practice' ? 'Practice'
      : snap.phase === 'RESULT' ? 'Run over'
      : `Attack ${Math.min(snap.possessionIndex + 1, 3)}/3`;
    setText('attack-label', els.attackLabel, attack);
    setText('setup-label', els.setupLabel, snap && snap.current ? snap.current.setupName : '—');
    setText('goals-value', els.goalsValue, snap ? String(snap.goals) : '0');
    const timer = snap && snap.current ? `${snap.current.timeLeft.toFixed(1)}s` : '—';
    setText('timer-value', els.timerValue, timer);
    setText('focus-value', els.focusValue, `${Math.max(0, ui.focusBudget).toFixed(1)}s`);
    if (cache['focus-active'] !== ui.focusActive) {
      cache['focus-active'] = ui.focusActive;
      els.focusChip.classList.toggle('active', ui.focusActive);
    }
    const frac = Math.max(0, Math.min(1, ui.focusBudget / 3));
    if (cache['focus-fill'] !== frac) {
      cache['focus-fill'] = frac;
      els.focusFill.style.width = `${(frac * 100).toFixed(1)}%`;
    }

    // Bottom controls.
    setPressed('btn-ball', els.btnBall, view.mode === 'BALL');
    for (const r of ['A', 'B', 'C']) {
      setPressed(`btn-run-${r}`, els[`btnRun${r}`], view.mode === 'RUN' && view.selectedRunner === r);
    }
    setPressed('btn-focus', els.btnFocus, !!ui.focusActive);
    setPressed('btn-slow-pressed', els.btnSlow, !!ui.slow);
    setText('btn-slow-label', els.btnSlow, ui.slow ? 'Slow 0.65×: on' : 'Slow 0.65×: off');
    setPressed('btn-mute', els.btnMute, !ui.muted);
    els.btnMute.classList.toggle('muted', !!ui.muted);
    if (cache['best-line-ui'] !== ui.bestLine) {
      cache['best-line-ui'] = ui.bestLine;
      setText('best-line', els.bestLine, ui.bestLine);
    }

    // Mode hint (one line, always current).
    let hint;
    if (view.activeRun) {
      hint = `RUN ACTIVE ${view.activeRun.runner} — CANCEL to stop it · BALL to take over after the pass`;
    } else if (view.mode === 'RUN' && view.selectedRunner) {
      hint = `RUN ${view.selectedRunner} — tap a spot, or arrows + Enter · B back to BALL`;
    } else if (view.owner === 'NONE') {
      hint = 'Loose ball — tap a teammate to send a run, or wait for the bounce';
    } else {
      hint = `BALL ${view.owner} — drag from the ball to shoot · tap space to move ${view.owner} · R picks a runner`;
    }
    setText('mode-hint', els.modeHint, hint);
  }

  // ---- wiring ----

  function onClick(el, fn) {
    el.addEventListener('click', (e) => {
      fn(e);
      // Mouse/touch activation returns focus to the canvas so the game
      // hotkeys keep working; keyboard activation keeps DOM focus.
      if (e.detail > 0 && cb.refocusCanvas) cb.refocusCanvas();
    });
  }

  onClick(els.btnStart, () => cb.onStartRun());
  onClick(els.btnPractice, () => cb.onStartPractice());
  onClick(els.btnSlow, () => cb.onSlow());
  onClick(els.btnHelp, () => cb.onHelp());
  onClick(els.btnPausedHelp, () => cb.onHelp());
  onClick(els.btnHelpClose, () => cb.onHelpClose());
  onClick(els.btnNext, () => cb.onNext());
  onClick(els.btnNextReplay, () => cb.onReplay());
  onClick(els.btnRetry, () => cb.onRetry());
  onClick(els.btnResultReplay, () => cb.onReplay());
  onClick(els.btnMenu, () => cb.onMenu());
  onClick(els.btnResume, () => cb.onResume());
  onClick(els.btnQuit, () => cb.onMenu());
  onClick(els.btnMute, () => cb.onMute());
  onClick(els.btnBall, () => cb.onBall());
  onClick(els.btnCancel, () => cb.onCancel());
  onClick(els.btnFocus, () => cb.onFocus());
  onClick(els.btnPause, () => cb.onPause());
  for (const r of ['A', 'B', 'C']) {
    onClick(els[`btnRun${r}`], () => cb.onRunner(r));
  }
  onClick(els.btnReplayExit, () => cb.onReplayExit());
  onClick(els.btnReplayPlay, () => cb.onReplayPlayToggle());
  els.replayScrub.addEventListener('input', () => cb.onReplaySeek(Number(els.replayScrub.value)));
  onClick(els.chooserCancel, () => { hideChoice(); cb.onChoiceCancel(); });

  // Two-step confirms: Restart run (pause menu) and Reset best (ready).
  onClick(els.btnRestart, () => {
    if (restartArmTimer) {
      clearTimeout(restartArmTimer);
      restartArmTimer = null;
      els.btnRestart.textContent = 'Restart run';
      cb.onRestart();
      return;
    }
    els.btnRestart.textContent = 'Tap again to confirm restart';
    restartArmTimer = setTimeout(() => {
      restartArmTimer = null;
      els.btnRestart.textContent = 'Restart run';
    }, 3000);
  });
  onClick(els.btnResetBest, () => {
    if (resetArmTimer) {
      clearTimeout(resetArmTimer);
      resetArmTimer = null;
      els.btnResetBest.textContent = 'Reset best score';
      cb.onResetBest();
      return;
    }
    els.btnResetBest.textContent = 'Tap again to confirm reset';
    resetArmTimer = setTimeout(() => {
      resetArmTimer = null;
      els.btnResetBest.textContent = 'Reset best score';
    }, 3000);
  });

  return {
    update,
    feedback,
    showScreen,
    showReplayBar,
    setReplayPlaying,
    showChoice,
    hideChoice,
    setChoiceHandler(fn) { choiceHandler = fn; },
  };
}
