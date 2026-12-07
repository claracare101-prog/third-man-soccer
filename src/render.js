// render.js — canvas rendering for THIRD MAN.
//
// Pure presentation: it only draws what the sim snapshot says. It never
// changes gameplay state. Logical pitch is 60 x 48 units, attack toward
// y = 0, so the goal sits at the TOP of the screen. The goal mouth is
// x 23..37 (TUNING.goalMinX / goalMaxX).
//
// The renderer is given a "view" each frame:
//   {
//     snap:   possessionSnapshot(pos) | null,   // players, ball, mark, phase, time
//     frame:  [tick, Ax,Ay, Bx,By, Cx,Cy, Dx,Dy, Ex,Ey, Kx,Ky, ballX, ballY, owner] | null,
//     ui: {
//       now,            // ms clock for pulses (pass performance.now())
//       reducedMotion,  // bool — kill trails / shake / marching ants
//       mode,           // 'BALL' | 'RUN'
//       selectedRunner, // 'A'|'B'|'C'|null  (pending run selection)
//       activeRun,      // {runner, x, y} | null (confirmed run, from our own commands)
//       runPreview,     // {x, y} | null (keyboard / pointer run waypoint preview)
//       aim,            // {x0,y0, x1,y1, speed} | null (kick drag in progress)
//       carryTarget,    // {x, y} | null
//       flash,          // {kind:'goal'|'tackle'|'save'|'post', x, y, until} | null
//       focus,          // bool — slow-mo vignette
//       showLanes,      // bool — draw pass lanes / mark link
//     }
//   }
// Either snap or frame supplies positions; snap wins when both are given.

const FIELD_W = 60;
const FIELD_H = 48;
const GOAL_MIN_X = 23;
const GOAL_MAX_X = 37;

// Palette — cobalt / navy shell, dark green pitch, coral attackers,
// cobalt defenders, ivory chalk. White lettering always gets a dark halo
// so it stays legible on the bright coral/cobalt discs (contrast fix).
const COLORS = {
  pitchA: '#0d3a22',
  pitchB: '#0f4529',
  chalk: 'rgba(245, 241, 230, 0.9)',
  chalkFaint: 'rgba(245, 241, 230, 0.35)',
  goalFrame: '#f5f1e6',
  goalNet: 'rgba(245, 241, 230, 0.28)',
  attacker: '#ff6f61',
  attackerDark: '#d84a3d',
  defender: '#4a90e2',
  defenderDark: '#2f6bc0',
  keeperRing: '#ffd166',
  ball: '#ffffff',
  ballMark: '#1c2733',
  runLine: '#ffd166',
  aimLine: '#ffffff',
  laneLine: 'rgba(255, 255, 255, 0.55)',
  markLine: 'rgba(74, 144, 226, 0.85)',
  pressure: '#ff5347',
  pressRing: 'rgba(255, 83, 71, 0.9)',
  focusTint: 'rgba(79, 140, 255, 0.10)',
  shadow: 'rgba(0, 0, 0, 0.35)',
};

const ATTACKERS = ['A', 'B', 'C'];
const DEFENDERS = ['D', 'E'];
const KEEPER = 'K';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function dist(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let cssW = 0;
  let cssH = 0;
  let dpr = 1;
  // Logical -> screen transform, recomputed on resize.
  let scale = 10;
  let ox = 0; // screen x of logical (0,0)
  let oy = 0; // screen y of logical (0,0)

  function resize(w, h, devicePixelRatio) {
    cssW = w;
    cssH = h;
    dpr = devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    const padX = Math.max(14, w * 0.03);
    const padTop = Math.max(26, h * 0.05);
    const padBottom = Math.max(16, h * 0.03);
    scale = Math.min((w - padX * 2) / FIELD_W, (h - padTop - padBottom) / FIELD_H);
    ox = (w - FIELD_W * scale) / 2;
    oy = padTop + (h - padTop - padBottom - FIELD_H * scale) / 2;
  }

  function sx(x) {
    return ox + x * scale;
  }
  function sy(y) {
    return oy + y * scale;
  }
  function toLogical(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    const px = clientX - r.left;
    const py = clientY - r.top;
    return {
      x: clamp((px - ox) / scale, 0, FIELD_W),
      y: clamp((py - oy) / scale, 0, FIELD_H),
    };
  }
  function pxPerUnit() {
    return scale;
  }

  function line(x0, y0, x1, y1) {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawPitch() {
    // Pitch slab with soft shadow and rounded corners.
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = '#08130d';
    roundRect(sx(-0.6), sy(-0.6), FIELD_W * scale + 1.2 * scale, FIELD_H * scale + 1.2 * scale, 14);
    ctx.fill();
    ctx.restore();

    // Mowing stripes — subtle alternating bands, no motion.
    for (let i = 0; i < 6; i += 1) {
      ctx.fillStyle = i % 2 === 0 ? COLORS.pitchA : COLORS.pitchB;
      ctx.fillRect(sx(i * 10), sy(0), 10 * scale, FIELD_H * scale);
    }

    // Chalk: boundary, halfway line, centre circle, penalty + goal boxes.
    ctx.strokeStyle = COLORS.chalk;
    ctx.fillStyle = COLORS.chalk;
    ctx.lineWidth = Math.max(1.5, 0.12 * scale);
    ctx.strokeRect(sx(0), sy(0), FIELD_W * scale, FIELD_H * scale);

    // Halfway line.
    line(sx(0), sy(24), sx(60), sy(24));
    // Centre circle.
    ctx.beginPath();
    ctx.arc(sx(30), sy(24), 6 * scale, 0, Math.PI * 2);
    ctx.stroke();
    // Centre spot.
    ctx.beginPath();
    ctx.arc(sx(30), sy(24), Math.max(2, 0.18 * scale), 0, Math.PI * 2);
    ctx.fill();

    // Penalty box (x 18..42, y 0..14) and goal box (x 23..37, y 0..6).
    ctx.strokeRect(sx(18), sy(0), 24 * scale, 14 * scale);
    ctx.strokeRect(sx(23), sy(0), 14 * scale, 6 * scale);
    // Penalty spot.
    ctx.beginPath();
    ctx.arc(sx(30), sy(10), Math.max(2, 0.18 * scale), 0, Math.PI * 2);
    ctx.fill();
    // Corner arcs.
    const corners = [[0, 0, 0], [60, 0, Math.PI / 2], [0, 48, -Math.PI / 2], [60, 48, Math.PI]];
    for (const [cx, cy, a0] of corners) {
      ctx.beginPath();
      ctx.arc(sx(cx), sy(cy), 1.2 * scale, a0, a0 + Math.PI / 2);
      ctx.stroke();
    }

    // Keeper's working line (y = 1): faint dashed guide so the keeper
    // holding its line reads visually.
    ctx.save();
    ctx.strokeStyle = COLORS.chalkFaint;
    ctx.setLineDash([4, 6]);
    ctx.lineWidth = 1;
    line(sx(GOAL_MIN_X - 1), sy(1), sx(GOAL_MAX_X + 1), sy(1));
    ctx.restore();

    drawGoal();
  }

  function drawGoal() {
    // Goal sits ABOVE the y=0 line (off the pitch, attack direction).
    const gx0 = sx(GOAL_MIN_X);
    const gx1 = sx(GOAL_MAX_X);
    const gy0 = sy(0);
    const depth = 2.6 * scale;
    const gy1 = gy0 - depth;
    // Net.
    ctx.save();
    ctx.fillStyle = 'rgba(245, 241, 230, 0.10)';
    ctx.fillRect(gx0, gy1, gx1 - gx0, depth);
    ctx.strokeStyle = COLORS.goalNet;
    ctx.lineWidth = 1;
    for (let x = gx0 + 6; x < gx1; x += 7) line(x, gy1, x, gy0);
    for (let y = gy1 + 6; y < gy0; y += 7) line(gx0, y, gx1, y);
    // Frame: bright posts + crossbar so the target reads at a glance.
    ctx.strokeStyle = COLORS.goalFrame;
    ctx.lineWidth = Math.max(3, 0.3 * scale);
    ctx.lineCap = 'round';
    line(gx0, gy0, gx0, gy1);
    line(gx1, gy0, gx1, gy1);
    line(gx0, gy1, gx1, gy1);
    ctx.restore();
    // "GOAL" label above the net.
    ctx.save();
    ctx.fillStyle = 'rgba(245, 241, 230, 0.85)';
    ctx.font = `700 ${Math.max(11, 0.9 * scale)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('GOAL', (gx0 + gx1) / 2, gy1 - 5);
    ctx.restore();
  }

  function drawPlayerDisc(id, x, y, opts) {
    const r = Math.max(11, 1.0 * scale);
    const px = sx(x);
    const py = sy(y);
    // Ground shadow.
    ctx.save();
    ctx.fillStyle = COLORS.shadow;
    ctx.beginPath();
    ctx.ellipse(px, py + r * 0.75, r * 0.9, r * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const isAttacker = ATTACKERS.includes(id);
    const isKeeper = id === KEEPER;
    const fill = isAttacker ? COLORS.attacker : COLORS.defender;
    const dark = isAttacker ? COLORS.attackerDark : COLORS.defenderDark;

    // Disc with a darker rim so it reads on the green.
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = dark;
    ctx.stroke();
    if (isKeeper) {
      // Gold ring: the keeper is the last line, visually distinct.
      ctx.beginPath();
      ctx.arc(px, py, r + 3, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = COLORS.keeperRing;
      ctx.stroke();
    }
    if (opts && opts.selected) {
      // Pending run selection: white halo.
      ctx.beginPath();
      ctx.arc(px, py, r + 6, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
    if (opts && opts.hasBall) {
      // Carrier: thin gold under-ring.
      ctx.beginPath();
      ctx.arc(px, py, r + 3, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = COLORS.keeperRing;
      ctx.stroke();
    }
    // Letter with a dark halo (contrast fix: white on coral/cobalt).
    ctx.font = `800 ${Math.round(r * 1.05)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(10, 18, 48, 0.85)';
    ctx.strokeText(id, px, py + 0.5);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(id, px, py + 0.5);
    ctx.restore();
  }

  function drawBall(x, y, vx, vy, reducedMotion) {
    const r = Math.max(5, 0.45 * scale);
    const px = sx(x);
    const py = sy(y);
    // Motion trail (skipped under reduced motion).
    const speed = Math.sqrt(vx * vx + vy * vy);
    if (!reducedMotion && speed > 4) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = Math.max(2, r * 0.7);
      ctx.lineCap = 'round';
      const back = clamp(speed * 0.06, 0.4, 2.2);
      line(px, py, px - (vx / speed) * back * scale, py - (vy / speed) * back * scale);
      ctx.restore();
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.ball;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(10,18,48,0.6)';
    ctx.stroke();
    // Pentagon-ish mark so the ball reads as a ball, not a dot.
    ctx.fillStyle = COLORS.ballMark;
    ctx.beginPath();
    ctx.arc(px, py, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawRunArrow(fromX, fromY, toX, toY, now, reducedMotion, active) {
    const dash = active ? [10, 7] : [6, 6];
    ctx.save();
    ctx.strokeStyle = COLORS.runLine;
    ctx.fillStyle = COLORS.runLine;
    ctx.lineWidth = active ? 3.5 : 2.5;
    ctx.setLineDash(dash);
    if (!reducedMotion && active) {
      ctx.lineDashOffset = -(now / 40) % 17;
    }
    line(sx(fromX), sy(fromY), sx(toX), sy(toY));
    ctx.setLineDash([]);
    // Arrowhead at the waypoint.
    const ang = Math.atan2(toY - fromY, toX - fromX);
    const ax = sx(toX);
    const ay = sy(toY);
    const head = Math.max(9, 0.9 * scale);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - head * Math.cos(ang - 0.42), ay - head * Math.sin(ang - 0.42));
    ctx.lineTo(ax - head * Math.cos(ang + 0.42), ay - head * Math.sin(ang + 0.42));
    ctx.closePath();
    ctx.fill();
    // Waypoint ring.
    ctx.beginPath();
    ctx.arc(ax, ay, Math.max(6, 0.55 * scale), 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.runLine;
    ctx.stroke();
    ctx.restore();
  }

  function drawAim(aim) {
    ctx.save();
    ctx.strokeStyle = COLORS.aimLine;
    ctx.lineWidth = 2.5;
    line(sx(aim.x0), sy(aim.y0), sx(aim.x1), sy(aim.y1));
    // Target reticle.
    ctx.beginPath();
    ctx.arc(sx(aim.x1), sy(aim.y1), Math.max(7, 0.6 * scale), 0, Math.PI * 2);
    ctx.strokeStyle = COLORS.aimLine;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(sx(aim.x1) - 10, sy(aim.y1));
    ctx.lineTo(sx(aim.x1) + 10, sy(aim.y1));
    ctx.moveTo(sx(aim.x1), sy(aim.y1) - 10);
    ctx.lineTo(sx(aim.x1), sy(aim.y1) + 10);
    ctx.stroke();
    // Power bar above the ball: drag length -> kick speed 16..48.
    const frac = clamp((aim.speed - 16) / 32, 0, 1);
    const bw = Math.max(46, 4.4 * scale);
    const bx = sx(aim.x0) - bw / 2;
    const by = sy(aim.y0) - Math.max(22, 2.2 * scale);
    ctx.fillStyle = 'rgba(10, 18, 48, 0.65)';
    roundRect(bx - 3, by - 3, bw + 6, 12, 6);
    ctx.fill();
    ctx.fillStyle = frac > 0.66 ? '#ff5347' : frac > 0.33 ? '#ffd166' : '#7ee787';
    roundRect(bx, by, bw * frac, 6, 3);
    ctx.fill();
    ctx.restore();
  }

  function drawPressureRing(carrier, defenders, now, reducedMotion) {
    // P1.1 tackle: a defender closing on a DRIBBLING carrier (speed > 3)
    // is a visible threat. Pulse an amber/red ring + a link to the
    // nearest defender so the tackle reads before it lands.
    const speed = Math.sqrt(carrier.vx * carrier.vx + carrier.vy * carrier.vy);
    if (speed <= 3) return;
    let nearest = null;
    let nearestD = Infinity;
    for (const d of defenders) {
      const dd = dist(carrier.x, carrier.y, d.x, d.y);
      if (dd < nearestD) {
        nearestD = dd;
        nearest = d;
      }
    }
    if (!nearest || nearestD > 2.6) return;
    const pulse = reducedMotion ? 0.5 : (Math.sin(now / 130) + 1) / 2;
    const r = Math.max(16, 1.55 * scale) + pulse * 4;
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx(carrier.x), sy(carrier.y), r, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = COLORS.pressRing;
    ctx.globalAlpha = 0.55 + pulse * 0.45;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.setLineDash([4, 5]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = COLORS.pressure;
    line(sx(carrier.x), sy(carrier.y), sx(nearest.x), sy(nearest.y));
    ctx.setLineDash([]);
    ctx.fillStyle = '#ff5347';
    ctx.font = `800 ${Math.max(11, 0.8 * scale)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('PRESSURE', sx(carrier.x), sy(carrier.y) - r - 6);
    ctx.restore();
  }

  function drawMarkLink(players, mark) {
    // E's mark: a thin link from E to the attacker it is covering, so the
    // third-man idea (drag the cover away) is readable on the pitch.
    if (!mark || !players.E || !players[mark]) return;
    const target = players[mark];
    ctx.save();
    ctx.strokeStyle = COLORS.markLine;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 5]);
    line(sx(players.E.x), sy(players.E.y), sx(target.x), sy(target.y));
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(74, 144, 226, 0.95)';
    ctx.font = `700 ${Math.max(10, 0.7 * scale)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const mx = (players.E.x + target.x) / 2;
    const my = (players.E.y + target.y) / 2;
    ctx.fillText('MARK', sx(mx), sy(my) - 5);
    ctx.restore();
  }

  function drawFlash(flash, now) {
    if (!flash) return;
    const remain = flash.until - now;
    if (remain <= 0) return;
    const frac = clamp(remain / 700, 0, 1);
    const color = flash.kind === 'goal' ? 'rgba(255, 209, 102, 0.9)'
      : flash.kind === 'tackle' ? 'rgba(255, 83, 71, 0.9)'
      : 'rgba(126, 231, 135, 0.9)';
    ctx.save();
    ctx.globalAlpha = frac;
    ctx.beginPath();
    ctx.arc(sx(flash.x), sy(flash.y), Math.max(20, 2.2 * scale) * (1.6 - frac * 0.6), 0, Math.PI * 2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
  }

  function render(view) {
    const ui = view.ui || {};
    const now = ui.now || 0;
    const reducedMotion = !!ui.reducedMotion;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    // Navy backdrop behind the pitch.
    ctx.fillStyle = '#0a1230';
    ctx.fillRect(0, 0, cssW, cssH);

    drawPitch();

    // Positions come from a snapshot or a replay frame.
    let players = null;
    let ball = null;
    let mark = null;
    if (view.snap) {
      players = view.snap.players;
      ball = view.snap.ball;
      mark = view.snap.mark;
    } else if (view.frame) {
      const f = view.frame;
      players = {
        A: { x: f[1], y: f[2], vx: 0, vy: 0 },
        B: { x: f[3], y: f[4], vx: 0, vy: 0 },
        C: { x: f[5], y: f[6], vx: 0, vy: 0 },
        D: { x: f[7], y: f[8], vx: 0, vy: 0 },
        E: { x: f[9], y: f[10], vx: 0, vy: 0 },
        K: { x: f[11], y: f[12], vx: 0, vy: 0 },
      };
      ball = { owner: f[15], x: f[13], y: f[14], vx: 0, vy: 0 };
    }
    if (!players || !ball) return;

    const owner = ball.owner;
    const carrier = owner && players[owner] ? players[owner] : null;

    // Passing lane: carrier -> selected runner (pending run), faint.
    if (ui.showLanes !== false && carrier && ui.selectedRunner && players[ui.selectedRunner]) {
      const t = players[ui.selectedRunner];
      ctx.save();
      ctx.strokeStyle = COLORS.laneLine;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 6]);
      line(sx(carrier.x), sy(carrier.y), sx(t.x), sy(t.y));
      ctx.restore();
    }

    // Mark link (E -> its mark) under the players.
    if (ui.showLanes !== false) drawMarkLink(players, mark);

    // Active run arrow under the players.
    if (ui.activeRun && players[ui.activeRun.runner]) {
      const r = players[ui.activeRun.runner];
      drawRunArrow(r.x, r.y, ui.activeRun.x, ui.activeRun.y, now, reducedMotion, true);
    }
    // Run preview (keyboard arrows / pointer hover) — fainter, not confirmed.
    if (ui.runPreview && ui.selectedRunner && players[ui.selectedRunner]) {
      const r = players[ui.selectedRunner];
      drawRunArrow(r.x, r.y, ui.runPreview.x, ui.runPreview.y, now, reducedMotion, false);
    }
    // Carry target marker.
    if (ui.carryTarget) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(sx(ui.carryTarget.x), sy(ui.carryTarget.y), Math.max(5, 0.45 * scale), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Players: defenders first, then attackers, keeper, so the carrier reads.
    for (const id of DEFENDERS) {
      if (players[id]) drawPlayerDisc(id, players[id].x, players[id].y, {});
    }
    for (const id of ATTACKERS) {
      if (!players[id]) continue;
      drawPlayerDisc(id, players[id].x, players[id].y, {
        selected: ui.selectedRunner === id,
        hasBall: owner === id,
      });
    }
    if (players.K) drawPlayerDisc(KEEPER, players.K.x, players.K.y, {});

    // Tackle pressure ring around a dribbling carrier.
    if (carrier && ATTACKERS.includes(owner)) {
      const defs = DEFENDERS.map((id) => players[id]).filter(Boolean);
      drawPressureRing(
        { x: carrier.x, y: carrier.y, vx: carrier.vx || 0, vy: carrier.vy || 0 },
        defs, now, reducedMotion,
      );
    }

    // Ball on top.
    drawBall(ball.x, ball.y, ball.vx || 0, ball.vy || 0, reducedMotion);

    // Aim line + power bar while dragging a kick.
    if (ui.aim) drawAim(ui.aim);

    drawFlash(ui.flash, now);

    // Focus vignette: the whole world is slow, say so on the canvas too.
    if (ui.focus) {
      ctx.save();
      ctx.fillStyle = COLORS.focusTint;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.font = `800 ${Math.max(12, 0.9 * scale)}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('FOCUS  ×0.2', sx(1), sy(46.2));
      ctx.restore();
    }
  }

  return { resize, render, toLogical, pxPerUnit };
}
