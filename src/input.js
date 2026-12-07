// THIRD MAN — input state machine (pure, no DOM, no imports).
//
// Three separate pieces of state, kept apart on purpose:
//   - carrier/owner: physical, from the sim snapshot (ball.owner)
//   - selected runner: the runner chosen for the NEXT run command
//     (unconfirmed; cleared back to BALL when the owner changes)
//   - active run: confirmed, from sim.activeRun (keeps going until its
//     waypoint, CANCEL, or the possession ends)
//
// Every gesture binds its mode, subject, owner and possession generation at
// pointerdown. If the owner, mode or possession state changes before the
// release, the gesture is cancelled — no hidden kick, carry or run. There
// is no queued kick while the ball is flying. The machine returns plain
// effect objects; the browser applies them (sim commands, feedback, UI).
// All geometry is in logical field units (x 0..60, y 0..48).

export const MODES = Object.freeze({ BALL: 'BALL', RUN: 'RUN' });
export const RUNNERS = Object.freeze(['A', 'B', 'C']);
export const ATTACKERS = Object.freeze(['A', 'B', 'C']);

export const INPUT_TUNING = Object.freeze({
  dragMin: 2.0, // logical units: below this a press/release is a tap
  kickMaxDrag: 14, // drag length mapping to full power
  chargeFullSeconds: 1.0, // hold time mapping to full power
  aimLength: 20, // kick target distance from the owner
  aimMinLength: 6,
  aimMaxLength: 30,
  aimRotateStep: 0.12, // radians per arrow press while charging
  carryNudge: 3.0,
  moveSpeed: 9, // logical units per second while a move key is held
  runPreviewStep: 2.0, // logical units per arrow press on the RUN preview
  kickMinSpeed: 16,
  kickMaxSpeed: 48,
});

const FIELD_W = 60;
const FIELD_H = 48;

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function isAttacker(id) { return ATTACKERS.includes(id); }

// Letter keys are stored lowercase so Shift does not split a held key.
function normKey(k) {
  if (typeof k === 'string' && k.length === 1) return k.toLowerCase();
  return k;
}

function isMoveKey(k) {
  return k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown'
    || k === 'w' || k === 'a' || k === 's' || k === 'd';
}

export function createInputMachine() {
  const T = INPUT_TUNING;

  // Latest sim context, refreshed by the browser every frame.
  let ctx = {
    phase: 'READY',
    owner: 'A',
    generation: 0,
    activeRun: null,
    ball: { x: 30, y: 34 },
    players: null,
  };

  let mode = MODES.BALL;
  let selectedRunner = null;
  let runPreview = null; // {x, y} unconfirmed RUN waypoint
  let carryTarget = null; // last carry target (arrow nudging base)
  let lastSentCarry = null;
  let gesture = null; // {kind:'drag-kick'|'space'|'pending-choice', ...}
  let charge = null; // {owner, generation, seconds, phi, length}
  const held = new Set(); // normalized move keys currently held

  // ---- context ----

  function setContext(next) {
    const ownerChanged = next.owner !== ctx.owner;
    const genChanged = next.generation !== ctx.generation;
    ctx = {
      phase: next.phase,
      owner: next.owner,
      generation: next.generation,
      activeRun: next.activeRun ? { ...next.activeRun } : null,
      ball: { x: next.ball.x, y: next.ball.y },
      players: next.players || null,
    };
    if (ownerChanged) {
      // Reception changes the carrier only. An unconfirmed RUN selection is
      // wiped back to BALL; the confirmed active run keeps going.
      if (mode === MODES.RUN) {
        mode = MODES.BALL;
        selectedRunner = null;
        runPreview = null;
      }
      carryTarget = null;
      lastSentCarry = null;
    }
    // Any owner / generation / liveness change before release cancels the
    // gesture outright — never a stale kick, carry or run.
    if (ownerChanged || genChanged || next.phase !== 'LIVE') {
      gesture = null;
      charge = null;
    }
    return [];
  }

  // ---- selection helpers ----

  function selectRunner(id) {
    mode = MODES.RUN;
    selectedRunner = id;
    runPreview = null;
  }

  function clearSelection() {
    mode = MODES.BALL;
    selectedRunner = null;
    runPreview = null;
  }

  // Candidates under a pointerdown: the ball, or an off-ball attacker.
  // The owner's marker is the ball itself, so it never double-counts.
  function candidatesAt(x, y, hitR) {
    const out = [];
    if (!ctx.players) return out;
    if (dist(x, y, ctx.ball.x, ctx.ball.y) <= hitR) {
      out.push({ kind: 'ball', id: 'BALL', x: ctx.ball.x, y: ctx.ball.y });
    }
    for (const id of ATTACKERS) {
      const p = ctx.players[id];
      if (!p) continue;
      if (dist(x, y, p.x, p.y) <= hitR && id !== ctx.owner) {
        out.push({ kind: 'runner', id, x: p.x, y: p.y });
      }
    }
    return out;
  }

  // ---- pointer ----

  function pointerDown(ev) {
    if (ctx.phase !== 'LIVE') return [];
    if (gesture) return []; // one active pointer only, no simultaneous gestures
    const cands = candidatesAt(ev.x, ev.y, ev.hitR);
    if (cands.length > 1) {
      // Ambiguous overlap: ask explicitly, never silently pick wrong.
      gesture = {
        kind: 'pending-choice', pointerId: ev.id,
        owner: ctx.owner, generation: ctx.generation,
        x: ev.x, y: ev.y, candidates: cands,
      };
      return [{ type: 'choice', candidates: cands, x: ev.x, y: ev.y }];
    }
    if (cands.length === 1) {
      const c = cands[0];
      if (c.kind === 'ball') {
        if (!isAttacker(ctx.owner)) {
          // Loose ball or opponent ball: tap selects BALL, no drag-kick.
          clearSelection();
          return [];
        }
        gesture = {
          kind: 'drag-kick', pointerId: ev.id,
          owner: ctx.owner, generation: ctx.generation,
          startX: ev.x, startY: ev.y, x: ev.x, y: ev.y,
        };
        return [];
      }
      if (c.kind === 'runner') {
        selectRunner(c.id);
        return [{ type: 'feedback', kind: 'info', text: `RUN ${c.id} — tap a spot to send the run` }];
      }
      return [];
    }
    // Empty space: start a space gesture; release confirms carry (BALL) or
    // the run waypoint (RUN). Dragging previews the target live.
    gesture = {
      kind: 'space', pointerId: ev.id,
      owner: ctx.owner, generation: ctx.generation,
      startX: ev.x, startY: ev.y, x: ev.x, y: ev.y,
    };
    if (mode === MODES.RUN && selectedRunner) {
      runPreview = { x: clamp(ev.x, 0, FIELD_W), y: clamp(ev.y, 0, FIELD_H) };
    }
    return [];
  }

  function pointerMove(ev) {
    if (!gesture || gesture.pointerId !== ev.id) return [];
    if (gesture.kind === 'pending-choice') return [];
    gesture.x = ev.x;
    gesture.y = ev.y;
    if (gesture.kind === 'space' && mode === MODES.RUN && selectedRunner) {
      runPreview = { x: clamp(ev.x, 0, FIELD_W), y: clamp(ev.y, 0, FIELD_H) };
    }
    return [];
  }

  function pointerUp(ev) {
    if (!gesture || gesture.pointerId !== ev.id) return [];
    const g = gesture;
    gesture = null;
    if (g.kind === 'pending-choice') return []; // the chooser owns the outcome
    if (!ev.inViewport || ev.overHud) {
      // A release that hits the HUD (or leaves the viewport) cancels a kick.
      if (g.kind === 'drag-kick') {
        return [{ type: 'feedback', kind: 'info', text: 'Shot cancelled — released over the HUD' }];
      }
      return [];
    }
    if (ctx.phase !== 'LIVE' || ctx.generation !== g.generation) return [];

    if (g.kind === 'drag-kick') {
      if (ctx.owner !== g.owner || !isAttacker(ctx.owner)) return [];
      const dx = ev.x - g.startX;
      const dy = ev.y - g.startY;
      const len = Math.hypot(dx, dy);
      if (len < T.dragMin) {
        // Tap on the ball: back to BALL mode, no kick.
        clearSelection();
        return [];
      }
      const power = clamp((len - T.dragMin) / (T.kickMaxDrag - T.dragMin), 0, 1);
      const speed = T.kickMinSpeed + power * (T.kickMaxSpeed - T.kickMinSpeed);
      const ux = dx / len;
      const uy = dy / len;
      const o = ctx.players[ctx.owner];
      return [{
        type: 'command',
        cmd: {
          kick: {
            x: clamp(o.x + ux * T.aimLength, 0, FIELD_W),
            y: clamp(o.y + uy * T.aimLength, 0, FIELD_H),
            speed: Math.round(speed),
          },
        },
      }];
    }

    if (g.kind === 'space') {
      const x = clamp(ev.x, 0, FIELD_W);
      const y = clamp(ev.y, 0, FIELD_H);
      if (mode === MODES.RUN && selectedRunner) {
        if (ctx.owner === selectedRunner) {
          return [{ type: 'feedback', kind: 'warn', text: `${selectedRunner} has the ball — pick another runner` }];
        }
        const cmd = { run: { runner: selectedRunner, x, y } };
        const r = selectedRunner;
        clearSelection();
        return [
          { type: 'command', cmd },
          { type: 'feedback', kind: 'info', text: `Run ${r} sent` },
        ];
      }
      // BALL mode: carry target — only while an attacker owns the ball.
      if (!isAttacker(ctx.owner)) return [];
      carryTarget = { x, y };
      lastSentCarry = { x, y };
      return [{ type: 'command', cmd: { carry: { x, y } } }];
    }
    return [];
  }

  function pointerCancel(ev) {
    if (gesture && gesture.pointerId === ev.id) gesture = null;
    return [];
  }

  // Resolve an ambiguous tap. 'ball' is a plain tap (mode BALL) — a drag
  // cannot start here because the pointer may already be gone.
  function choose(sel) {
    if (!gesture || gesture.kind !== 'pending-choice') return [];
    gesture = null;
    if (sel.kind === 'ball') {
      clearSelection();
      return [{ type: 'feedback', kind: 'info', text: 'Ball selected' }];
    }
    if (sel.kind === 'runner' && RUNNERS.includes(sel.id)) {
      selectRunner(sel.id);
      return [{ type: 'feedback', kind: 'info', text: `RUN ${sel.id} — tap a spot to send the run` }];
    }
    return [];
  }

  function dismissChoice() {
    if (gesture && gesture.kind === 'pending-choice') gesture = null;
    return [];
  }

  // ---- keyboard ----

  // Aim angle phi, screen-compass style: 0 = straight at the goal,
  // positive = clockwise. Unit vector in logical coords: (sin phi, -cos phi).
  function defaultAimPhi() {
    const o = ctx.players ? ctx.players[ctx.owner] : null;
    if (!o) return 0;
    return Math.atan2(30 - o.x, o.y);
  }

  function handleMoveKey(k) {
    if (charge) {
      // Arrows / WASD during a charge adjust the aim only.
      if (k === 'ArrowLeft' || k === 'a') charge.phi -= T.aimRotateStep;
      else if (k === 'ArrowRight' || k === 'd') charge.phi += T.aimRotateStep;
      else if (k === 'ArrowUp' || k === 'w') charge.length = clamp(charge.length + 2, T.aimMinLength, T.aimMaxLength);
      else if (k === 'ArrowDown' || k === 's') charge.length = clamp(charge.length - 2, T.aimMinLength, T.aimMaxLength);
      return [];
    }
    if (mode === MODES.RUN && selectedRunner) {
      // Arrows move the RUN preview (WASD does not — spec: arrows only).
      if (!k.startsWith('Arrow')) return [];
      if (!runPreview) {
        const p = ctx.players[selectedRunner];
        runPreview = { x: p.x, y: p.y };
      }
      const d = T.runPreviewStep;
      if (k === 'ArrowLeft') runPreview.x -= d;
      if (k === 'ArrowRight') runPreview.x += d;
      if (k === 'ArrowUp') runPreview.y -= d;
      if (k === 'ArrowDown') runPreview.y += d;
      runPreview.x = clamp(runPreview.x, 0, FIELD_W);
      runPreview.y = clamp(runPreview.y, 0, FIELD_H);
      return [];
    }
    if (mode === MODES.BALL) {
      // WASD / arrows move the carrier; held keys keep moving in tick().
      held.add(normKey(k));
      return nudgeCarry();
    }
    return [];
  }

  function nudgeCarry() {
    if (!isAttacker(ctx.owner) || !ctx.players[ctx.owner]) return [];
    let dx = 0;
    let dy = 0;
    for (const k of held) {
      if (k === 'ArrowLeft' || k === 'a') dx -= 1;
      if (k === 'ArrowRight' || k === 'd') dx += 1;
      if (k === 'ArrowUp' || k === 'w') dy -= 1;
      if (k === 'ArrowDown' || k === 's') dy += 1;
    }
    if (!dx && !dy) return [];
    const len = Math.hypot(dx, dy);
    const o = ctx.players[ctx.owner];
    const base = carryTarget || { x: o.x, y: o.y };
    const nx = clamp(base.x + (dx / len) * T.carryNudge, 0, FIELD_W);
    const ny = clamp(base.y + (dy / len) * T.carryNudge, 0, FIELD_H);
    carryTarget = { x: nx, y: ny };
    lastSentCarry = { x: nx, y: ny };
    return [{ type: 'command', cmd: { carry: { x: nx, y: ny } } }];
  }

  function keyDown(ev) {
    if (!ev.canvasFocused || ev.onControl) return [];
    if (ctx.phase !== 'LIVE') return [];
    const k = ev.key;
    if (k === 'Tab') return []; // Tab / Shift-Tab only move DOM focus
    if (k === 'Escape') {
      // Cancel, then pause — in that order.
      const effects = [];
      charge = null;
      gesture = null;
      if (ctx.activeRun) effects.push({ type: 'command', cmd: { cancelRun: true } });
      if (mode === MODES.RUN) clearSelection();
      effects.push({ type: 'pause-toggle' });
      return effects;
    }
    if (ev.repeat) {
      // Repeats only steer aim / preview / carrier — never a kick or toggle.
      if (isMoveKey(k)) return handleMoveKey(k);
      return [];
    }
    switch (k) {
      case 'r':
      case 'R': {
        const idx = selectedRunner ? RUNNERS.indexOf(selectedRunner) : -1;
        const next = RUNNERS[(idx + 1) % RUNNERS.length];
        selectRunner(next);
        return [{ type: 'feedback', kind: 'info', text: `RUN ${next} — arrows move the spot, Enter sends it` }];
      }
      case 'b':
      case 'B':
        clearSelection();
        return [];
      case 'Enter': {
        if (mode === MODES.RUN && selectedRunner && runPreview) {
          if (ctx.owner === selectedRunner) {
            return [{ type: 'feedback', kind: 'warn', text: `${selectedRunner} has the ball — pick another runner` }];
          }
          const cmd = { run: { runner: selectedRunner, x: runPreview.x, y: runPreview.y } };
          const r = selectedRunner;
          clearSelection();
          return [
            { type: 'command', cmd },
            { type: 'feedback', kind: 'info', text: `Run ${r} sent` },
          ];
        }
        if (mode === MODES.RUN) {
          return [{ type: 'feedback', kind: 'info', text: 'Move the spot with the arrow keys first' }];
        }
        return [];
      }
      case ' ':
        if (charge) return [];
        if (mode !== MODES.BALL) {
          return [{ type: 'feedback', kind: 'info', text: 'Press B for BALL mode to shoot' }];
        }
        if (!isAttacker(ctx.owner)) {
          return [{ type: 'feedback', kind: 'warn', text: 'No attacker has the ball' }];
        }
        charge = {
          owner: ctx.owner,
          generation: ctx.generation,
          seconds: 0,
          phi: defaultAimPhi(),
          length: T.aimLength,
        };
        return [];
      case 'f':
      case 'F':
        return [{ type: 'focus-toggle' }];
      case 'p':
      case 'P':
        return [{ type: 'pause-toggle' }];
      default:
        if (isMoveKey(k)) return handleMoveKey(k);
        return [];
    }
  }

  function keyUp(ev) {
    held.delete(normKey(ev.key));
    if (ev.key === ' ') {
      if (!charge) return [];
      const c = charge;
      charge = null;
      // Release only kicks while the bound owner still has the ball.
      if (ctx.phase !== 'LIVE' || ctx.owner !== c.owner || !isAttacker(ctx.owner)
        || ctx.generation !== c.generation) {
        return [];
      }
      const power = clamp(c.seconds / T.chargeFullSeconds, 0, 1);
      const speed = T.kickMinSpeed + power * (T.kickMaxSpeed - T.kickMinSpeed);
      const o = ctx.players[ctx.owner];
      const ux = Math.sin(c.phi);
      const uy = -Math.cos(c.phi);
      return [{
        type: 'command',
        cmd: {
          kick: {
            x: clamp(o.x + ux * c.length, 0, FIELD_W),
            y: clamp(o.y + uy * c.length, 0, FIELD_H),
            speed: Math.round(speed),
          },
        },
      }];
    }
    return [];
  }

  // Advance held-key movement and the charge clock. Called every frame.
  function tick(dt) {
    const effects = [];
    if (charge) charge.seconds += dt;
    if (held.size > 0 && mode === MODES.BALL && !charge
      && ctx.phase === 'LIVE' && isAttacker(ctx.owner) && ctx.players && ctx.players[ctx.owner]) {
      let dx = 0;
      let dy = 0;
      for (const k of held) {
        if (k === 'ArrowLeft' || k === 'a') dx -= 1;
        if (k === 'ArrowRight' || k === 'd') dx += 1;
        if (k === 'ArrowUp' || k === 'w') dy -= 1;
        if (k === 'ArrowDown' || k === 's') dy += 1;
      }
      if (dx || dy) {
        const len = Math.hypot(dx, dy);
        const o = ctx.players[ctx.owner];
        const base = carryTarget || { x: o.x, y: o.y };
        const nx = clamp(base.x + (dx / len) * T.moveSpeed * dt, 0, FIELD_W);
        const ny = clamp(base.y + (dy / len) * T.moveSpeed * dt, 0, FIELD_H);
        carryTarget = { x: nx, y: ny };
        if (!lastSentCarry || dist(nx, ny, lastSentCarry.x, lastSentCarry.y) >= 0.5) {
          lastSentCarry = { x: nx, y: ny };
          effects.push({ type: 'command', cmd: { carry: { x: nx, y: ny } } });
        }
      }
    }
    return effects;
  }

  // Blur / cancel / pause: drop held keys and any charge WITHOUT a kick.
  function blur() {
    held.clear();
    charge = null;
    gesture = null;
    return [];
  }

  function cancelAll() { return blur(); }

  // ---- HUD button presses (same rules as the keys) ----

  function pressBallButton() {
    charge = null;
    gesture = null;
    clearSelection();
    return [];
  }

  function pressRunnerButton(id) {
    if (!RUNNERS.includes(id)) return [];
    charge = null;
    selectRunner(id);
    return [{ type: 'feedback', kind: 'info', text: `RUN ${id} — tap a spot to send the run` }];
  }

  function pressCancelButton() {
    const effects = [];
    charge = null;
    gesture = null;
    if (ctx.activeRun) effects.push({ type: 'command', cmd: { cancelRun: true } });
    if (mode === MODES.RUN) clearSelection();
    if (effects.length === 0) {
      effects.push({ type: 'feedback', kind: 'info', text: 'Nothing to cancel' });
    } else {
      effects.push({ type: 'feedback', kind: 'info', text: 'Run cancelled' });
    }
    return effects;
  }

  function pressFocusButton() { return [{ type: 'focus-toggle' }]; }
  function pressPauseButton() { return [{ type: 'pause-toggle' }]; }

  // ---- view for render + HUD ----

  function getView() {
    let aim = null;
    if (gesture && gesture.kind === 'drag-kick' && isAttacker(ctx.owner) && ctx.players) {
      const o = ctx.players[ctx.owner];
      const dx = gesture.x - gesture.startX;
      const dy = gesture.y - gesture.startY;
      const len = Math.hypot(dx, dy);
      if (o && len >= T.dragMin) {
        const power = clamp((len - T.dragMin) / (T.kickMaxDrag - T.dragMin), 0, 1);
        const ux = dx / len;
        const uy = dy / len;
        const segLen = 5 + power * 7;
        aim = { x1: o.x, y1: o.y, x2: o.x + ux * segLen, y2: o.y + uy * segLen, power, kind: 'drag' };
      }
    } else if (charge && isAttacker(ctx.owner) && ctx.players) {
      const o = ctx.players[ctx.owner];
      if (o) {
        const power = clamp(charge.seconds / T.chargeFullSeconds, 0, 1);
        const ux = Math.sin(charge.phi);
        const uy = -Math.cos(charge.phi);
        const segLen = 5 + power * 7;
        aim = { x1: o.x, y1: o.y, x2: o.x + ux * segLen, y2: o.y + uy * segLen, power, kind: 'charge' };
      }
    }
    return {
      mode,
      selectedRunner,
      runPreview: runPreview ? { ...runPreview } : null,
      carryTarget: carryTarget ? { ...carryTarget } : null,
      aim,
      gestureActive: gesture !== null,
      chargeActive: charge !== null,
      owner: ctx.owner,
      phase: ctx.phase,
      activeRun: ctx.activeRun ? { ...ctx.activeRun } : null,
    };
  }

  return {
    setContext,
    getView,
    pointerDown,
    pointerMove,
    pointerUp,
    pointerCancel,
    choose,
    dismissChoice,
    keyDown,
    keyUp,
    tick,
    blur,
    cancelAll,
    pressBallButton,
    pressRunnerButton,
    pressCancelButton,
    pressFocusButton,
    pressPauseButton,
  };
}
