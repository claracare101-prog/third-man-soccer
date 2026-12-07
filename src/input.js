// input.js — pointer + keyboard input for THIRD MAN (grammar P2).
//
// Three separate states, never conflated:
//   - carrier / owner (physical, owned by the sim)
//   - selected runner (pending run command, chosen by the player)
//   - active run (confirmed, already sent to the sim)
//
// Every gesture binds its mode, subject, owner and possession generation
// at pointerdown. If the owner / mode / state changes before release, the
// gesture is cancelled — no stealth kick, carry or run. A kick drag that
// hits the HUD, leaves the viewport, or is pointercancelled is cancelled.
//
// Pointer grammar (one active pointer; touch = one finger):
//   - pointerdown on the ball marker  -> start a kick drag (bind owner).
//     Drag sets aim + power (drag length -> speed 16..48); release kicks.
//     A tap on the ball with no drag just selects BALL mode.
//   - pointerdown on a teammate (no ball) -> select that runner (RUN mode).
//     Next tap on empty space confirms the run waypoint for that runner.
//   - pointerdown on empty space -> BALL mode: carry order to that point.
//     RUN mode: confirm the run waypoint for the selected runner.
//   - If a tap hits both the ball and a teammate (overlap), the HUD
//     chooser decides explicitly — input never silently picks the wrong one.
//   - BALL button / B key clears a pending selection (not the active run).
//   - CANCEL clears the active run + selection + aim, never kicks.
//
// Keyboard (only while the canvas has focus; hotkeys are ignored while a
// HUD button/chooser has focus, where Enter/Space activate that control):
//   - R cycles the runner (non-carriers only); arrows move the run preview
//     in RUN mode, Enter confirms the run.
//   - WASD / arrows move the carrier in BALL mode (carry target follows).
//   - Space (hold) charges a kick in BALL mode with an attacker owner;
//     arrows steer the aim while charging; release kicks. Charge is
//     time-bounded (0 -> 1.2 s maps to speed 16 -> 48).
//   - B returns to BALL mode. F toggles focus. P toggles pause.
//   - Esc cancels aim/selection first, then pauses.
//   - Key repeat never creates extra kicks or toggles.
//
// The module emits logical commands through hooks and never touches the
// sim. The match loop (browser.js) turns them into stepRun commands.
//
// hooks:
//   getSnapshot()            -> current possession snapshot | null
//   getPhase()               -> 'LIVE' | 'READY' | ... (only LIVE accepts play input)
//   getGeneration()          -> number, bumps each new possession
//   getOwner()               -> 'A'|'B'|'C'|'D'|'E'|'K'|null
//   onCarry(x, y)            -> carry order for the carrier
//   onKick(x, y, speed)      -> kick to (x,y) at speed
//   onRun(runner, x, y)      -> confirm a run
//   onCancelRun()            -> cancel active run + selection + aim
//   onSelectRunner(id|null)  -> runner selection changed
//   onModeChange(mode)       -> 'BALL' | 'RUN'
//   onToggleFocus()          -> F pressed
//   onPauseToggle()          -> P pressed / Esc pressed twice
//   onAmbiguous(options, resolve) -> overlap tap; options [{kind:'ball'|'runner', id}]
//   onAnyInput()             -> any pointer/key while in attract/ready
//   onCharge(aim|null)       -> keyboard charge aim preview (for render)

const FIELD_W = 60;
const FIELD_H = 48;
const KICK_MIN = 16;
const KICK_MAX = 48;
const CHARGE_SECONDS = 1.2;
const TAP_SLOP_PX = 10; // pointer movement under this is a tap, not a drag
const HIT_PX = 44; // minimum interaction radius in CSS px (spec)

const ATTACKERS = ['A', 'B', 'C'];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function dragSpeed(dragLenUnits) {
  // Drag length 0..24 logical units maps to kick speed 16..48.
  return clamp(KICK_MIN + (clamp(dragLenUnits, 0, 24) / 24) * (KICK_MAX - KICK_MIN), KICK_MIN, KICK_MAX);
}

export function createInput(canvas, hooks, geom) {
  // geom: { toLogical(clientX, clientY) -> {x, y}, pxPerUnit() -> number }
  const state = {
    mode: 'BALL', // 'BALL' | 'RUN'
    selectedRunner: null,
    gesture: null, // {kind:'kick'|'tap', pointerId, owner, generation, startX, startY, moved}
    charging: false,
    chargeStart: 0,
    chargeAimAngle: -Math.PI / 2, // toward the goal (up, y=0) by default
    runPreview: null, // {x, y} keyboard run preview
    heldKeys: new Set(),
    pendingChooser: null, // {options, at:{x,y}, pointerId}
    escArmed: false, // Esc pressed once (cancelled something) — next Esc pauses
  };

  function live() {
    return hooks.getPhase() === 'LIVE';
  }

  function setMode(mode) {
    if (state.mode === mode) return;
    state.mode = mode;
    if (mode === 'BALL') {
      state.selectedRunner = null;
      state.runPreview = null;
      hooks.onSelectRunner(null);
    }
    hooks.onModeChange(mode);
  }

  function selectRunner(id) {
    // The carrier cannot be given an off-ball run.
    if (id && hooks.getOwner() === id) {
      hooks.onSelectRunner(null);
      return false;
    }
    state.selectedRunner = id || null;
    state.runPreview = null;
    if (id) setMode('RUN');
    hooks.onSelectRunner(state.selectedRunner);
    return true;
  }

  function cancelAll() {
    state.gesture = null;
    state.charging = false;
    state.runPreview = null;
    state.pendingChooser = null;
    selectRunner(null);
    hooks.onCharge(null);
    hooks.onCancelRun();
  }

  function clearSelectionOnly() {
    state.selectedRunner = null;
    state.runPreview = null;
    state.charging = false;
    hooks.onCharge(null);
    hooks.onSelectRunner(null);
    setMode('BALL');
  }

  // --- hit testing -------------------------------------------------------
  // Returns the nearest hittable target within 44 CSS px, or null.
  // Targets: the ball (carrier position) and each attacker without the ball.
  function hitTargets(logical) {
    const snap = hooks.getSnapshot();
    if (!snap || !snap.players || !snap.ball) return [];
    const radiusUnits = HIT_PX / geom.pxPerUnit();
    const out = [];
    const owner = snap.ball.owner;
    if (owner && snap.players[owner]) {
      const p = snap.players[owner];
      const d = Math.hypot(p.x - logical.x, p.y - logical.y);
      if (d <= radiusUnits) out.push({ kind: 'ball', id: owner, d });
    }
    for (const id of ATTACKERS) {
      if (id === owner) continue;
      const p = snap.players[id];
      if (!p) continue;
      const d = Math.hypot(p.x - logical.x, p.y - logical.y);
      if (d <= radiusUnits) out.push({ kind: 'runner', id, d });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }

  // --- pointer -----------------------------------------------------------
  function onPointerDown(e) {
    hooks.onAnyInput();
    if (state.gesture || state.pendingChooser) return; // one pointer at a time
    if (!live()) return;
    const logical = geom.toLogical(e.clientX, e.clientY);
    const targets = hitTargets(logical);
    canvas.setPointerCapture(e.pointerId);

    if (targets.length > 1) {
      // Overlap: never silently pick the wrong object — ask explicitly.
      state.pendingChooser = { options: targets.slice(0, 3), at: logical, pointerId: e.pointerId };
      hooks.onAmbiguous(state.pendingChooser.options, resolveChooser);
      return;
    }
    if (targets.length === 1 && targets[0].kind === 'ball') {
      // Kick drag, bound to the owner at pointerdown.
      state.gesture = {
        kind: 'kick', pointerId: e.pointerId,
        owner: hooks.getOwner(), generation: hooks.getGeneration(),
        startX: logical.x, startY: logical.y, moved: false,
      };
      return;
    }
    if (targets.length === 1 && targets[0].kind === 'runner') {
      // Select the runner; the waypoint comes from the next tap.
      selectRunner(targets[0].id);
      state.gesture = {
        kind: 'tap', pointerId: e.pointerId,
        owner: hooks.getOwner(), generation: hooks.getGeneration(),
        startX: logical.x, startY: logical.y, moved: false,
      };
      return;
    }
    // Empty space.
    if (state.mode === 'RUN' && state.selectedRunner) {
      // Confirm the run waypoint for the selected runner.
      hooks.onRun(state.selectedRunner, logical.x, logical.y);
      selectRunner(null);
      setMode('BALL');
    } else {
      // Carry order for the carrier.
      hooks.onCarry(logical.x, logical.y);
    }
    state.gesture = {
      kind: 'tap', pointerId: e.pointerId,
      owner: hooks.getOwner(), generation: hooks.getGeneration(),
      startX: logical.x, startY: logical.y, moved: false,
    };
  }

  function onPointerMove(e) {
    if (!state.gesture || state.gesture.pointerId !== e.pointerId) return;
    const logical = geom.toLogical(e.clientX, e.clientY);
    const dx = (logical.x - state.gesture.startX) * geom.pxPerUnit();
    const dy = (logical.y - state.gesture.startY) * geom.pxPerUnit();
    if (Math.hypot(dx, dy) > TAP_SLOP_PX) state.gesture.moved = true;
    if (state.gesture.kind === 'kick' && state.gesture.moved) {
      // Aim preview: drag from the ball marker to the target.
      const snap = hooks.getSnapshot();
      const owner = snap && snap.ball ? snap.ball.owner : state.gesture.owner;
      const carrier = snap && snap.players && owner ? snap.players[owner] : null;
      const x0 = carrier ? carrier.x : state.gesture.startX;
      const y0 = carrier ? carrier.y : state.gesture.startY;
      const dragLen = Math.hypot(logical.x - x0, logical.y - y0);
      hooks.onCharge({ x0, y0, x1: logical.x, y1: logical.y, speed: dragSpeed(dragLen) });
    }
  }

  function onPointerUp(e) {
    if (!state.gesture || state.gesture.pointerId !== e.pointerId) return;
    const g = state.gesture;
    state.gesture = null;
    if (g.kind !== 'kick') return;
    // Gesture binding: owner / generation changed mid-gesture -> cancel.
    if (hooks.getOwner() !== g.owner || hooks.getGeneration() !== g.generation || !live()) {
      hooks.onCharge(null);
      return;
    }
    const logical = geom.toLogical(e.clientX, e.clientY);
    const snap = hooks.getSnapshot();
    const carrier = snap && snap.players && g.owner ? snap.players[g.owner] : null;
    if (!carrier) {
      hooks.onCharge(null);
      return;
    }
    // A tap on the ball (no drag) is not a kick — it just selects BALL.
    const dragLen = Math.hypot(logical.x - carrier.x, logical.y - carrier.y);
    if (!g.moved || dragLen < 1.5) {
      hooks.onCharge(null);
      setMode('BALL');
      return;
    }
    hooks.onCharge(null);
    hooks.onKick(clamp(logical.x, 0, FIELD_W), clamp(logical.y, 0, FIELD_H), dragSpeed(dragLen));
  }

  function onPointerCancel(e) {
    if (state.gesture && state.gesture.pointerId === e.pointerId) {
      state.gesture = null;
      hooks.onCharge(null);
    }
    if (state.pendingChooser && state.pendingChooser.pointerId === e.pointerId) {
      state.pendingChooser = null;
    }
  }

  function resolveChooser(choice) {
    // choice: {kind:'ball'|'runner', id} | null (dismissed)
    const pending = state.pendingChooser;
    state.pendingChooser = null;
    if (!pending || !choice) return;
    if (choice.kind === 'runner') {
      selectRunner(choice.id);
    } else {
      setMode('BALL');
    }
  }

  // --- keyboard ----------------------------------------------------------
  function carrierPos() {
    const snap = hooks.getSnapshot();
    if (!snap || !snap.ball || !snap.players) return null;
    const owner = snap.ball.owner;
    return owner && snap.players[owner] ? snap.players[owner] : null;
  }

  function cycleRunner() {
    const owner = hooks.getOwner();
    const options = ATTACKERS.filter((id) => id !== owner);
    if (options.length === 0) return;
    const idx = options.indexOf(state.selectedRunner);
    selectRunner(options[(idx + 1) % options.length]);
  }

  function chargeSpeed() {
    const held = (performance.now() - state.chargeStart) / 1000;
    return clamp(KICK_MIN + (clamp(held, 0, CHARGE_SECONDS) / CHARGE_SECONDS) * (KICK_MAX - KICK_MIN), KICK_MIN, KICK_MAX);
  }

  function chargeAimPoint() {
    const carrier = carrierPos();
    if (!carrier) return null;
    const len = 20;
    return {
      x: clamp(carrier.x + Math.cos(state.chargeAimAngle) * len, 0, FIELD_W),
      y: clamp(carrier.y + Math.sin(state.chargeAimAngle) * len, 0, FIELD_H),
    };
  }

  function updateChargePreview() {
    if (!state.charging) return;
    const carrier = carrierPos();
    const aim = chargeAimPoint();
    if (!carrier || !aim) {
      hooks.onCharge(null);
      return;
    }
    hooks.onCharge({ x0: carrier.x, y0: carrier.y, x1: aim.x, y1: aim.y, speed: chargeSpeed() });
  }

  function moveVector() {
    // WASD / arrows as a unit vector; used for carry in BALL mode and for
    // the run preview in RUN mode.
    let x = 0;
    let y = 0;
    const k = state.heldKeys;
    if (k.has('ArrowLeft') || k.has('KeyA')) x -= 1;
    if (k.has('ArrowRight') || k.has('KeyD')) x += 1;
    if (k.has('ArrowUp') || k.has('KeyW')) y -= 1;
    if (k.has('ArrowDown') || k.has('KeyS')) y += 1;
    if (x === 0 && y === 0) return null;
    const len = Math.hypot(x, y);
    return { x: x / len, y: y / len };
  }

  // Called once per frame by the match loop: held movement keys become a
  // carry order (BALL) or move the run preview (RUN).
  function pollHeldKeys() {
    if (!live()) return;
    const v = moveVector();
    if (!v) return;
    if (state.charging) {
      // While charging, arrows steer the aim only.
      state.chargeAimAngle = Math.atan2(v.y, v.x);
      updateChargePreview();
      return;
    }
    if (state.mode === 'RUN' && state.selectedRunner) {
      const snap = hooks.getSnapshot();
      const p = snap && snap.players ? snap.players[state.selectedRunner] : null;
      if (!p) return;
      const base = state.runPreview || { x: p.x, y: p.y };
      state.runPreview = {
        x: clamp(base.x + v.x * 0.6, 0, FIELD_W),
        y: clamp(base.y + v.y * 0.6, 0, FIELD_H),
      };
      return;
    }
    if (state.mode === 'BALL') {
      const carrier = carrierPos();
      if (!carrier) return;
      hooks.onCarry(
        clamp(carrier.x + v.x * 8, 0, FIELD_W),
        clamp(carrier.y + v.y * 8, 0, FIELD_H),
      );
    }
  }

  function onKeyDown(e) {
    hooks.onAnyInput();
    // Hotkeys only while the canvas itself has focus. While a HUD button
    // or the chooser has focus, Enter/Space activate that control.
    if (document.activeElement !== canvas) return;
    if (e.repeat) return; // key repeat never makes extra kicks / toggles
    const code = e.code;
    if (code === 'Space' || code.startsWith('Arrow') || code === 'KeyW' || code === 'KeyA'
      || code === 'KeyS' || code === 'KeyD') {
      e.preventDefault();
    }
    if (!live()) {
      if (code === 'KeyP') hooks.onPauseToggle();
      return;
    }
    switch (code) {
      case 'KeyR': {
        cycleRunner();
        state.escArmed = false;
        break;
      }
      case 'KeyB': {
        clearSelectionOnly();
        state.escArmed = false;
        break;
      }
      case 'KeyF': {
        hooks.onToggleFocus();
        break;
      }
      case 'KeyP': {
        hooks.onPauseToggle();
        break;
      }
      case 'Escape': {
        if (state.charging || state.selectedRunner || state.gesture) {
          cancelAll();
          state.escArmed = true; // next Esc pauses
        } else if (state.escArmed) {
          hooks.onPauseToggle();
          state.escArmed = false;
        } else {
          hooks.onPauseToggle();
        }
        break;
      }
      case 'Enter': {
        if (state.mode === 'RUN' && state.selectedRunner && state.runPreview) {
          hooks.onRun(state.selectedRunner, state.runPreview.x, state.runPreview.y);
          selectRunner(null);
          setMode('BALL');
        }
        break;
      }
      case 'Space': {
        // Charge a kick only in BALL mode with an attacker owner.
        if (state.mode === 'BALL' && ATTACKERS.includes(hooks.getOwner())) {
          state.charging = true;
          state.chargeStart = performance.now();
          state.chargeAimAngle = -Math.PI / 2;
          updateChargePreview();
        }
        break;
      }
      default: {
        if (code.startsWith('Arrow') || code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD') {
          state.heldKeys.add(code);
        }
        break;
      }
    }
  }

  function onKeyUp(e) {
    const code = e.code;
    state.heldKeys.delete(code);
    if (code === 'Space' && state.charging) {
      state.charging = false;
      const aim = chargeAimPoint();
      hooks.onCharge(null);
      // Gesture binding: owner must still be the one who started charging.
      if (aim && live() && ATTACKERS.includes(hooks.getOwner())) {
        hooks.onKick(aim.x, aim.y, chargeSpeed());
      }
    }
  }

  function onBlur() {
    // Blur / pause clears held keys and any charge — never a release kick.
    state.heldKeys.clear();
    if (state.charging) {
      state.charging = false;
      hooks.onCharge(null);
    }
    state.gesture = null;
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('keydown', onKeyDown);
  canvas.addEventListener('keyup', onKeyUp);
  canvas.addEventListener('blur', onBlur);

  function destroy() {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    canvas.removeEventListener('keydown', onKeyDown);
    canvas.removeEventListener('keyup', onKeyUp);
    canvas.removeEventListener('blur', onBlur);
  }

  return {
    state,
    setMode,
    selectRunner,
    clearSelectionOnly,
    cancelAll,
    resolveChooser,
    pollHeldKeys,
    destroy,
    get runPreview() {
      return state.runPreview;
    },
  };
}
