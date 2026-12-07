// THIRD MAN — canvas 2D renderer. Draws a sim snapshot (or a replay frame)
// onto a letterboxed 60x48 logical pitch. No DOM writes, no network, no
// external assets. Logical y = 0 is the goal line at the top of the screen;
// logical y grows downward, same orientation as screen pixels.
//
// Springs (critically damped, response 0.4 s) drive visual-only motion —
// aim-line length and the goal flash — so they start from the currently
// displayed value and never lock input. Player and ball positions are drawn
// exactly from the snapshot: gameplay geometry must never lag.

import { TUNING } from './sim.js';

export const FIELD_W = TUNING.fieldW; // 60
export const FIELD_H = TUNING.fieldH; // 48

const COLORS = {
  ink: '#0b1020',
  pitchA: '#155231',
  pitchB: '#0f4527',
  chalk: 'rgba(242, 234, 216, 0.9)',
  chalkFaint: 'rgba(242, 234, 216, 0.32)',
  net: 'rgba(242, 234, 216, 0.55)',
  coral: '#ff6f61',
  coralDark: '#a03d33',
  cobalt: '#5b8cff',
  cobaltDark: '#2f4ea8',
  cobaltLight: '#8fb0ff',
  ivory: '#f2ead8',
  ball: '#ffffff',
  gold: '#ffd166',
  darkText: '#1c0b09',
};

const PLAYER_IDS = ['A', 'B', 'C', 'D', 'E', 'K'];

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

// Critically damped spring (damping 1.0, response 0.4 s by default).
// update() integrates from the current displayed value, so a retarget
// mid-flight never jumps and never blocks input.
export function createSpring(response = 0.4, damping = 1.0) {
  const w = (2 * Math.PI) / response;
  const k = w * w;
  const c = 2 * damping * w;
  let x = 0;
  let v = 0;
  let target = 0;
  return {
    get value() { return x; },
    set(v0) { x = v0; v = 0; target = v0; },
    setTarget(t) { target = t; },
    update(dt) {
      const a = k * (target - x) - c * v;
      v += a * dt;
      x += v * dt;
      return x;
    },
  };
}

// Convert a recorded replay frame
// [tick, Ax,Ay, Bx,By, Cx,Cy, Dx,Dy, Ex,Ey, Kx,Ky, ballX, ballY, owner]
// into the snapshot shape draw() accepts.
export function frameToSnapshot(frame, setupName) {
  const players = {};
  for (let i = 0; i < PLAYER_IDS.length; i += 1) {
    const id = PLAYER_IDS[i];
    players[id] = {
      id,
      team: id === 'D' || id === 'E' ? 'def' : id === 'K' ? 'gk' : 'atk',
      x: frame[1 + i * 2],
      y: frame[2 + i * 2],
      vx: 0,
      vy: 0,
    };
  }
  return {
    setupIndex: 0,
    setupName: setupName || '',
    tick: frame[0],
    time: frame[0] / 60,
    timeLeft: Math.max(0, TUNING.possessionTime - frame[0] / 60),
    phase: 'LIVE',
    endReason: null,
    scored: false,
    players,
    ball: { x: frame[13], y: frame[14], vx: 0, vy: 0, owner: frame[15] },
    mark: null,
    activeRun: null,
    carryTarget: null,
  };
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let cssW = 1;
  let cssH = 1;
  let dpr = 1;
  let scale = 1;
  let ox = 0;
  let oy = 0;

  const aimSpring = createSpring(0.4, 1.0);
  const flashSpring = createSpring(0.4, 1.0);
  let lastFlashKey = null;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    cssW = Math.max(1, rect.width);
    cssH = Math.max(1, rect.height);
    dpr = Math.min(2.5, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
    ox = (cssW - FIELD_W * scale) / 2;
    oy = (cssH - FIELD_H * scale) / 2;
  }

  function pxPerUnit() { return scale; }

  function sx(x) { return ox + x * scale; }
  function sy(y) { return oy + y * scale; }

  function toScreen(x, y) { return { x: sx(x), y: sy(y) }; }

  function toLogical(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - ox) / scale,
      y: (clientY - rect.top - oy) / scale,
    };
  }

  function drawPitch() {
    ctx.fillStyle = COLORS.ink;
    ctx.fillRect(0, 0, cssW, cssH);
    // Mowing stripes.
    const stripeW = FIELD_W / 6;
    for (let i = 0; i < 6; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? COLORS.pitchA : COLORS.pitchB;
      ctx.fillRect(sx(i * stripeW), sy(0), stripeW * scale + 1, FIELD_H * scale);
    }
    // Chalk lines.
    ctx.strokeStyle = COLORS.chalkFaint;
    ctx.lineWidth = Math.max(1, 0.12 * scale);
    ctx.strokeRect(sx(0), sy(0), FIELD_W * scale, FIELD_H * scale);
    // Penalty box and six-yard box (attack is toward y = 0).
    ctx.strokeStyle = COLORS.chalk;
    ctx.lineWidth = Math.max(1.5, 0.16 * scale);
    ctx.strokeRect(sx(18), sy(0), 24 * scale, 13 * scale);
    ctx.strokeRect(sx(24), sy(0), 12 * scale, 5.5 * scale);
    // Penalty spot.
    ctx.fillStyle = COLORS.chalk;
    ctx.beginPath();
    ctx.arc(sx(30), sy(8.5), Math.max(2, 0.22 * scale), 0, Math.PI * 2);
    ctx.fill();
    // Penalty arc (circle around the spot, outside the box).
    const arcR = 9.15 * scale;
    const a1 = Math.atan2(13 - 8.5, 22.03 - 30);
    const a2 = Math.atan2(13 - 8.5, 37.97 - 30);
    ctx.beginPath();
    ctx.arc(sx(30), sy(8.5), arcR, a1, a2, true);
    ctx.stroke();
    // Halfway hint at the bottom edge.
    ctx.strokeStyle = COLORS.chalkFaint;
    ctx.beginPath();
    ctx.moveTo(sx(0), sy(48));
    ctx.lineTo(sx(60), sy(48));
    ctx.stroke();
  }

  function drawGoal(now, reducedMotion) {
    const gx0 = TUNING.goalMinX;
    const gx1 = TUNING.goalMaxX;
    // Net: faint grid above the goal line, in the letterbox strip.
    ctx.strokeStyle = COLORS.net;
    ctx.lineWidth = Math.max(1, 0.08 * scale);
    for (let x = gx0; x <= gx1; x += 2) {
      ctx.beginPath();
      ctx.moveTo(sx(x), sy(0));
      ctx.lineTo(sx(x), sy(-2.1));
      ctx.stroke();
    }
    for (let y = -0.7; y >= -2.1; y -= 0.7) {
      ctx.beginPath();
      ctx.moveTo(sx(gx0), sy(y));
      ctx.lineTo(sx(gx1), sy(y));
      ctx.stroke();
    }
    // Bright mouth: glow + crossbar + posts.
    const glow = reducedMotion ? 0.10 : 0.10 + 0.05 * Math.sin(now * 2.2);
    ctx.fillStyle = `rgba(255, 209, 102, ${glow.toFixed(3)})`;
    ctx.fillRect(sx(gx0 - 1), sy(-2.1), (gx1 - gx0 + 2) * scale, 2.1 * scale);
    ctx.strokeStyle = COLORS.gold;
    ctx.lineWidth = Math.max(2, 0.3 * scale);
    ctx.beginPath();
    ctx.moveTo(sx(gx0), sy(0));
    ctx.lineTo(sx(gx1), sy(0));
    ctx.stroke();
    for (const px of TUNING.postX) {
      ctx.fillStyle = COLORS.ivory;
      ctx.beginPath();
      ctx.arc(sx(px), sy(0), Math.max(3, 0.34 * scale), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawArrow(x1, y1, x2, y2, color, width, dashed) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dashed ? [0.9 * scale, 0.7 * scale] : []);
    ctx.beginPath();
    ctx.moveTo(sx(x1), sy(y1));
    ctx.lineTo(sx(x2), sy(y2));
    ctx.stroke();
    ctx.setLineDash([]);
    const ang = Math.atan2(sy(y2) - sy(y1), sx(x2) - sx(x1));
    const ah = Math.max(6, 0.9 * scale);
    ctx.beginPath();
    ctx.moveTo(sx(x2), sy(y2));
    ctx.lineTo(sx(x2) - ah * Math.cos(ang - 0.42), sy(y2) - ah * Math.sin(ang - 0.42));
    ctx.lineTo(sx(x2) - ah * Math.cos(ang + 0.42), sy(y2) - ah * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fill();
  }

  function drawPlayerShape(id, p, now, reducedMotion, isOwner, isMarked, isRunner) {
    const r = Math.max(11, 1.05 * scale);
    const cx = sx(p.x);
    const cy = sy(p.y);
    // Shadow.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + r * 0.75, r * 0.9, r * 0.32, 0, 0, Math.PI * 2);
    ctx.fill();
    // Body: attackers circle, defenders triangle, keeper diamond.
    // Shape + letter, never colour alone.
    if (id === 'D' || id === 'E') {
      ctx.fillStyle = COLORS.cobalt;
      ctx.strokeStyle = COLORS.cobaltDark;
      ctx.lineWidth = Math.max(1.5, 0.14 * scale);
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r * 0.95, cy + r * 0.8);
      ctx.lineTo(cx - r * 0.95, cy + r * 0.8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (id === 'K') {
      ctx.fillStyle = COLORS.cobaltLight;
      ctx.strokeStyle = COLORS.cobaltDark;
      ctx.lineWidth = Math.max(1.5, 0.14 * scale);
      ctx.beginPath();
      ctx.moveTo(cx, cy - r * 1.05);
      ctx.lineTo(cx + r * 0.95, cy);
      ctx.lineTo(cx, cy + r * 1.05);
      ctx.lineTo(cx - r * 0.95, cy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = COLORS.coral;
      ctx.strokeStyle = COLORS.coralDark;
      ctx.lineWidth = Math.max(1.5, 0.14 * scale);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    // Letter (dark halo first so white stays legible on cobalt: 3.16:1
    // fill alone is below text contrast; halo is cobaltDark, 7.56:1).
    ctx.fillStyle = id === 'K' ? '#10182e' : (id === 'D' || id === 'E' ? '#ffffff' : COLORS.darkText);
    ctx.font = `800 ${Math.max(11, 1.05 * scale)}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (id === 'D' || id === 'E') {
      ctx.strokeStyle = COLORS.cobaltDark;
      ctx.lineWidth = Math.max(2, 0.22 * scale);
      ctx.strokeText(id, cx, cy + 0.5);
    }
    ctx.fillText(id, cx, cy + 0.5);
    // Velocity tick (pose / motion cue).
    const sp = Math.hypot(p.vx, p.vy);
    if (sp > 0.8) {
      const ux = p.vx / sp;
      const uy = p.vy / sp;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = Math.max(2, 0.2 * scale);
      ctx.beginPath();
      ctx.moveTo(cx + ux * r * 0.4, cy + uy * r * 0.4);
      ctx.lineTo(cx + ux * r * 1.7, cy + uy * r * 1.7);
      ctx.stroke();
    }
    // Owner ring + kick pose (short limb toward motion or goal).
    if (isOwner) {
      ctx.strokeStyle = COLORS.ivory;
      ctx.lineWidth = Math.max(2, 0.22 * scale);
      ctx.beginPath();
      ctx.arc(cx, cy, r + 3.5, 0, Math.PI * 2);
      ctx.stroke();
      const fx = sp > 0.8 ? p.vx / sp : 0;
      const fy = sp > 0.8 ? p.vy / sp : -1;
      ctx.strokeStyle = COLORS.coralDark;
      ctx.lineWidth = Math.max(2.5, 0.26 * scale);
      ctx.beginPath();
      ctx.moveTo(cx + fx * r * 0.7, cy + fy * r * 0.7);
      ctx.lineTo(cx + fx * r * 1.55, cy + fy * r * 1.55);
      ctx.stroke();
    }
    // Marked by E: small cobalt badge.
    if (isMarked) {
      ctx.fillStyle = COLORS.cobalt;
      ctx.beginPath();
      ctx.arc(cx + r * 0.75, cy - r * 0.75, Math.max(3, 0.3 * scale), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = COLORS.ivory;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // Selected runner (unconfirmed): gold ring.
    if (isRunner) {
      const pulse = reducedMotion ? 0 : 1.5 * Math.sin(now * 5);
      ctx.strokeStyle = COLORS.gold;
      ctx.lineWidth = Math.max(2, 0.22 * scale);
      ctx.beginPath();
      ctx.arc(cx, cy, r + 6 + pulse, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function drawBall(ball, now, reducedMotion) {
    const cx = sx(ball.x);
    const cy = sy(ball.y);
    const r = Math.max(5, 0.5 * scale);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + r * 0.8, r * 0.9, r * 0.3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = COLORS.ball;
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Visual spin pattern only — the sim has no spin physics.
    const a = reducedMotion ? 0.6 : now * 3.2;
    ctx.strokeStyle = 'rgba(11,16,32,0.55)';
    ctx.lineWidth = Math.max(1, 0.12 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.55, a, a + Math.PI * 0.9);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.55, a + Math.PI, a + Math.PI * 1.9);
    ctx.stroke();
  }

  function drawFlash(flash, now, dt, reducedMotion) {
    if (!flash) return;
    const age = now - flash.at;
    if (age < 0 || age > 1.0) return;
    const key = `${flash.kind}:${flash.at}`;
    if (key !== lastFlashKey) {
      lastFlashKey = key;
      flashSpring.set(0);
      flashSpring.setTarget(1);
    }
    const t = reducedMotion ? Math.min(1, age / 0.4) : flashSpring.update(dt);
    const alpha = Math.max(0, 1 - t);
    let cx = 30;
    let cy = 2;
    let color = COLORS.gold;
    if (flash.kind === 'post') { cx = flash.x || 30; cy = 0; color = COLORS.ivory; }
    if (flash.kind === 'save') {
      cx = 30; cy = 1; color = COLORS.cobaltLight;
    }
    const radius = (2 + 15 * t) * scale;
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = Math.max(2, 0.35 * scale);
    ctx.beginPath();
    ctx.arc(sx(cx), sy(cy), radius, 0, Math.PI * 2);
    ctx.stroke();
    if (flash.kind === 'goal') {
      ctx.fillStyle = COLORS.gold;
      ctx.globalAlpha = alpha * 0.10;
      ctx.fillRect(sx(0), sy(0), FIELD_W * scale, FIELD_H * scale);
    }
    ctx.globalAlpha = 1;
  }

  // snapshot: possessionSnapshot() shape (or frameToSnapshot output).
  // view: input machine getView() — {mode, selectedRunner, runPreview,
  //   carryTarget, aim, activeRun, owner}.
  // ui: {now (seconds), dt (seconds), reducedMotion, flash|null}.
  function draw(snapshot, view, ui) {
    const now = ui.now || 0;
    const dt = ui.dt || 1 / 60;
    const reducedMotion = !!ui.reducedMotion;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawPitch();
    drawGoal(now, reducedMotion);
    if (!snapshot) return;

    const players = snapshot.players;
    const owner = snapshot.ball.owner;

    // E's mark link (thin dotted line, cover cue).
    if (snapshot.mark && players.E && players[snapshot.mark] && snapshot.mark !== owner) {
      ctx.strokeStyle = 'rgba(91,140,255,0.5)';
      ctx.lineWidth = Math.max(1, 0.1 * scale);
      ctx.setLineDash([0.4 * scale, 0.5 * scale]);
      ctx.beginPath();
      ctx.moveTo(sx(players.E.x), sy(players.E.y));
      ctx.lineTo(sx(players[snapshot.mark].x), sy(players[snapshot.mark].y));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Carry target: dotted line + ring.
    if (snapshot.carryTarget && owner && players[owner]) {
      const o = players[owner];
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.75)';
      ctx.lineWidth = Math.max(1.5, 0.16 * scale);
      ctx.setLineDash([0.35 * scale, 0.45 * scale]);
      ctx.beginPath();
      ctx.moveTo(sx(o.x), sy(o.y));
      ctx.lineTo(sx(snapshot.carryTarget.x), sy(snapshot.carryTarget.y));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = COLORS.gold;
      ctx.beginPath();
      ctx.arc(sx(snapshot.carryTarget.x), sy(snapshot.carryTarget.y), Math.max(4, 0.55 * scale), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Active run: dashed path + arrow + pulsing waypoint ring.
    const run = snapshot.activeRun;
    if (run && players[run.runner]) {
      const p = players[run.runner];
      drawArrow(p.x, p.y, run.tx, run.ty, COLORS.gold, Math.max(2, 0.22 * scale), true);
      const pulse = reducedMotion ? 0 : 1.6 * Math.sin(now * 5);
      ctx.strokeStyle = COLORS.gold;
      ctx.lineWidth = Math.max(2, 0.2 * scale);
      ctx.beginPath();
      ctx.arc(sx(run.tx), sy(run.ty), Math.max(5, 0.8 * scale) + pulse, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Unconfirmed run preview (keyboard arrows / space tap in RUN mode).
    if (view && view.runPreview && view.selectedRunner && players[view.selectedRunner]) {
      const p = players[view.selectedRunner];
      drawArrow(p.x, p.y, view.runPreview.x, view.runPreview.y, 'rgba(255,209,102,0.8)', Math.max(2, 0.2 * scale), true);
      ctx.strokeStyle = 'rgba(255,209,102,0.8)';
      ctx.beginPath();
      ctx.arc(sx(view.runPreview.x), sy(view.runPreview.y), Math.max(5, 0.8 * scale), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Players (ball owner last so the ring stays visible).
    const order = PLAYER_IDS.filter((id) => id !== owner);
    if (owner && players[owner]) order.push(owner);
    for (const id of order) {
      const p = players[id];
      if (!p) continue;
      drawPlayerShape(
        id, p, now, reducedMotion,
        id === owner,
        snapshot.mark === id,
        view && view.selectedRunner === id && view.mode === 'RUN',
      );
    }

    // Aim line: solid, short initial segment only — direction, never a
    // predicted interception. Length eases through the spring.
    if (view && view.aim && owner && players[owner]) {
      const a = view.aim;
      const targetLen = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
      if (Math.abs(aimSpring.value - targetLen) > 0.01 || aimSpring.value === 0) {
        aimSpring.setTarget(targetLen);
      }
      const shownLen = reducedMotion ? targetLen : aimSpring.update(dt);
      const dx = a.x2 - a.x1;
      const dy = a.y2 - a.y1;
      const len = Math.hypot(dx, dy) || 1;
      const ex = a.x1 + (dx / len) * shownLen;
      const ey = a.y1 + (dy / len) * shownLen;
      drawArrow(a.x1, a.y1, ex, ey, COLORS.ivory, Math.max(2.5, 0.3 * scale), false);
      // Power arc around the ball.
      const pr = Math.max(7, 1.9 * scale);
      ctx.strokeStyle = a.power > 0.66 ? COLORS.coral : COLORS.gold;
      ctx.lineWidth = Math.max(3, 0.3 * scale);
      ctx.beginPath();
      ctx.arc(sx(a.x1), sy(a.y1), pr, -Math.PI / 2, -Math.PI / 2 + a.power * Math.PI * 2);
      ctx.stroke();
    } else {
      aimSpring.set(0);
      aimSpring.setTarget(0);
    }

    drawBall(snapshot.ball, now, reducedMotion);
    drawFlash(ui.flash, now, dt, reducedMotion);
  }

  return { resize, draw, toLogical, toScreen, pxPerUnit };
}
