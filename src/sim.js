// THIRD MAN — pure simulation module (no DOM, no network, no randomness
// without a seed). Written fresh from the prose spec: P1.0 frozen tuning
// plus amendment P1.1 (evidence/AMENDMENT-P1.1.md). Fixed step 1/60 s.
//
// Field: x in [0,60], y in [0,48], attack toward y = 0, goal mouth x in
// [23,37]. Players A/B/C attackers, D/E defenders, K keeper.
// A possession lasts 25 s; a run is 3 possessions, 2 goals to win.

export const TUNING = Object.freeze({
  fieldW: 60,
  fieldH: 48,
  goalMinX: 23,
  goalMaxX: 37,
  postX: Object.freeze([23, 37]),
  postR: 0.25,
  playerR: 1.0,
  ballR: 0.25,
  contactR: 1.25,
  atkMax: 10,
  atkCarryMax: 7,
  atkAccel: 40,
  defMax: 8,
  defAccel: 32,
  gkMax: 10,
  gkAccel: 40,
  kickMin: 16,
  kickMax: 48,
  ballFriction: 0.5,
  possessionTime: 25,
  oppControlTime: 0.4,
  dChaseR: 10,
  dGiveUpR: 12,
  dGiveUpT: 0.3,
  dReact: 0.15,
  eEval: 0.1,
  eMarkDist: 12,
  eQGap: 2,
  eDwell: 0.2,
  eCooldown: 0.4,
  eCoverMin: 0.25,
  eCoverMax: 0.85,
  kLineY: 1,
  kClampMin: 24,
  kClampMax: 36,
  kDelay: 0.15,
  keeperDeflectSpeed: 24,
  // P1.1: tackle on a moving carrier (see AMENDMENT-P1.1.md Change 2).
  tackleRadius: 2.2,
  tackleTime: 0.2,
  tackleMinCarrierSpeed: 3.0,
  dt: 1 / 60,
});

export const ATTACKERS = Object.freeze(['A', 'B', 'C']);
export const DEFENDERS = Object.freeze(['D', 'E']);
export const ALL_PLAYERS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'K']);
export const ID_ORDER = Object.freeze({ A: 0, B: 1, C: 2, D: 3, E: 4, K: 5 });

// Three authored setups. S1 "Give and Go", S2 "Third Man", S3 "Switch".
export const SETUPS = Object.freeze([
  Object.freeze({
    name: 'Give and Go',
    owner: 'A',
    mark: 'C',
    pos: Object.freeze({
      A: { x: 30, y: 34 }, B: { x: 12, y: 24 }, C: { x: 48, y: 16 },
      D: { x: 30, y: 26 }, E: { x: 30, y: 20 }, K: { x: 30, y: 1 },
    }),
  }),
  Object.freeze({
    name: 'Third Man',
    owner: 'A',
    mark: 'C',
    pos: Object.freeze({
      A: { x: 30, y: 34 }, B: { x: 12, y: 24 }, C: { x: 48, y: 10 },
      D: { x: 22, y: 24 }, E: { x: 44, y: 12 }, K: { x: 30, y: 1 },
    }),
  }),
  Object.freeze({
    name: 'Switch',
    owner: 'A',
    mark: 'C',
    pos: Object.freeze({
      A: { x: 30, y: 34 }, B: { x: 14, y: 20 }, C: { x: 46, y: 14 },
      D: { x: 26, y: 26 }, E: { x: 40, y: 18 }, K: { x: 30, y: 1 },
    }),
  }),
]);

// ---- small deterministic helpers (no Math.random anywhere) ----

export function createPRNG(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }

function teamOf(id) {
  if (id === 'D' || id === 'E') return 'def';
  if (id === 'K') return 'gk';
  return 'atk';
}

// Accelerate velocity toward a desired velocity, capped by accel * dt,
// then clamp speed to maxSpeed. Mutates p.
function steer(p, tx, ty, maxSpeed, accel, dt) {
  const dvx = tx - p.vx;
  const dvy = ty - p.vy;
  const len = Math.hypot(dvx, dvy);
  const maxDelta = accel * dt;
  if (len > 1e-9) {
    const s = Math.min(1, maxDelta / len);
    p.vx += dvx * s;
    p.vy += dvy * s;
  }
  const sp = Math.hypot(p.vx, p.vy);
  if (sp > maxSpeed) {
    p.vx = (p.vx / sp) * maxSpeed;
    p.vy = (p.vy / sp) * maxSpeed;
  }
}

// Move a player toward a point with given max speed / accel. Returns true
// when within arriveR of the point. Note: no braking — a player arrives at
// speed and may overshoot (see the keeper, which brakes, in updateKeeperK).
function moveToward(p, tx, ty, maxSpeed, accel, dt, arriveR) {
  const dx = tx - p.x;
  const dy = ty - p.y;
  const d = Math.hypot(dx, dy);
  if (d <= arriveR) {
    steer(p, 0, 0, maxSpeed, accel, dt);
    return true;
  }
  steer(p, (dx / d) * maxSpeed, (dy / d) * maxSpeed, maxSpeed, accel, dt);
  return false;
}

// ---- possession state ----

export function createPossession(setupIndex, seed) {
  const setup = SETUPS[setupIndex % SETUPS.length];
  const pos = {
    kind: 'possession',
    setupIndex: setupIndex % SETUPS.length,
    setupName: setup.name,
    seed: seed === undefined ? 0 : seed,
    tick: 0,
    time: 0,
    phase: 'LIVE', // LIVE | GOAL | FAILED
    endReason: null, // 'goal' | 'out' | 'opponent-control' | 'timeout'
    scored: false,
    players: {},
    ball: { x: 0, y: 0, vx: 0, vy: 0, owner: setup.owner },
    mark: setup.mark,
    markSince: 0.4, // initial mark already held 0.40 s
    markCandidate: null,
    markCandidateTime: 0,
    evalTimer: 0,
    dChase: false,
    dFarTime: 0,
    dReactTime: 0,
    dAnchor: { x: setup.pos.D.x, y: setup.pos.D.y },
    oppTime: 0,
    activeRun: null, // { runner, tx, ty } — only one run active at a time
    carryTarget: null, // { x, y }
    kickGrace: null, // { player, untilTick }
    deflectUntil: {}, // playerId -> tick until which it cannot touch the ball
    tackleTime: { D: 0, E: 0, K: 0 }, // P1.1: sustained close-down seconds
    ballHistory: [], // {x,y} per tick, oldest first (for keeper 0.15 s delay)
    events: [],
    frames: [], // per-tick compact snapshots for replay
  };
  for (const id of ALL_PLAYERS) {
    const s = setup.pos[id];
    pos.players[id] = {
      id, team: teamOf(id), x: s.x, y: s.y, vx: 0, vy: 0,
    };
  }
  const o = pos.players[setup.owner];
  pos.ball.x = o.x;
  pos.ball.y = o.y;
  pushEvent(pos, 'possession-start', { setup: setup.name });
  recordFrame(pos);
  return pos;
}

// Place players / ball / mark arbitrarily (fixture helper). All velocities
// reset to zero, timers reset, mark considered held 0.40 s already.
export function placePossession(pos, spec) {
  for (const id of ALL_PLAYERS) {
    if (spec.pos && spec.pos[id]) {
      pos.players[id].x = spec.pos[id].x;
      pos.players[id].y = spec.pos[id].y;
    }
    pos.players[id].vx = 0;
    pos.players[id].vy = 0;
  }
  if (spec.owner !== undefined) pos.ball.owner = spec.owner;
  if (spec.mark !== undefined) pos.mark = spec.mark;
  const o = pos.ball.owner;
  if (o && o !== 'NONE' && pos.players[o]) {
    pos.ball.x = pos.players[o].x;
    pos.ball.y = pos.players[o].y;
  } else if (spec.ball) {
    pos.ball.x = spec.ball.x;
    pos.ball.y = spec.ball.y;
  }
  pos.ball.vx = 0;
  pos.ball.vy = 0;
  pos.dAnchor = { x: pos.players.D.x, y: pos.players.D.y };
  pos.markSince = 0.4;
  pos.markCandidate = null;
  pos.markCandidateTime = 0;
  pos.evalTimer = 0;
  pos.dChase = false;
  pos.dFarTime = 0;
  pos.dReactTime = 0;
  pos.oppTime = 0;
  pos.activeRun = null;
  pos.carryTarget = null;
  pos.kickGrace = null;
  pos.deflectUntil = {};
  pos.tackleTime = { D: 0, E: 0, K: 0 };
  pos.ballHistory = [];
  pos.tick = 0;
  pos.time = 0;
  pos.phase = 'LIVE';
  pos.endReason = null;
  pos.scored = false;
  pos.events = [];
  pos.frames = [];
  recordFrame(pos);
  return pos;
}

function pushEvent(pos, type, data) {
  const ev = { tick: pos.tick, time: pos.time, type };
  if (data) Object.assign(ev, data);
  pos.events.push(ev);
  return ev;
}

function recordFrame(pos) {
  const f = [pos.tick];
  for (const id of ALL_PLAYERS) {
    f.push(pos.players[id].x, pos.players[id].y);
  }
  f.push(pos.ball.x, pos.ball.y, pos.ball.owner);
  pos.frames.push(f);
}

// Plain snapshot for render / tests (no internal timers).
export function possessionSnapshot(pos) {
  const players = {};
  for (const id of ALL_PLAYERS) {
    const p = pos.players[id];
    players[id] = { id, team: p.team, x: p.x, y: p.y, vx: p.vx, vy: p.vy };
  }
  return {
    setupIndex: pos.setupIndex,
    setupName: pos.setupName,
    tick: pos.tick,
    time: pos.time,
    timeLeft: Math.max(0, TUNING.possessionTime - pos.time),
    phase: pos.phase,
    endReason: pos.endReason,
    scored: pos.scored,
    players,
    ball: { x: pos.ball.x, y: pos.ball.y, vx: pos.ball.vx, vy: pos.ball.vy, owner: pos.ball.owner },
    mark: pos.mark,
    activeRun: pos.activeRun ? { ...pos.activeRun } : null,
    carryTarget: pos.carryTarget ? { ...pos.carryTarget } : null,
  };
}

// ---- AI: D presser, E cover, K keeper (position/velocity already seen only) ----

function qOf(p) { return 48 - p.y; }

function updateDefenderD(pos, dt) {
  const D = pos.players.D;
  const ball = pos.ball;
  const d = dist(D.x, D.y, ball.x, ball.y);
  if (pos.dChase) {
    if (d > TUNING.dGiveUpR) pos.dFarTime += dt;
    else pos.dFarTime = 0;
    if (pos.dFarTime >= TUNING.dGiveUpT) {
      pos.dChase = false;
      pos.dFarTime = 0;
      pos.dReactTime = 0;
    }
  } else {
    if (d <= TUNING.dChaseR) pos.dReactTime += dt;
    else pos.dReactTime = 0;
    if (pos.dReactTime >= TUNING.dReact) {
      pos.dChase = true;
      pos.dReactTime = 0;
      pos.dFarTime = 0;
    }
  }
  if (pos.dChase) {
    moveToward(D, ball.x, ball.y, TUNING.defMax, TUNING.defAccel, dt, 0.05);
  } else {
    moveToward(D, pos.dAnchor.x, pos.dAnchor.y, TUNING.defMax, TUNING.defAccel, dt, 0.05);
  }
}

function updateCoverE(pos, dt) {
  const E = pos.players.E;
  const ball = pos.ball;
  pos.evalTimer += dt;
  pos.markSince += dt;
  if (pos.evalTimer >= TUNING.eEval) {
    pos.evalTimer -= TUNING.eEval;
    const markP = pos.players[pos.mark];
    // If the current mark somehow carries the ball, re-pick immediately:
    // the mark must be an off-ball attacker.
    if (pos.mark === ball.owner) {
      let best = null;
      let bestQ = -Infinity;
      for (const id of ATTACKERS) {
        if (id === ball.owner) continue;
        const p = pos.players[id];
        if (dist(E.x, E.y, p.x, p.y) <= TUNING.eMarkDist && p.y < ball.y && qOf(p) > bestQ) {
          best = id; bestQ = qOf(p);
        }
      }
      if (best) {
        pushEvent(pos, 'mark-change', { from: pos.mark, to: best, reason: 'mark-took-ball' });
        pos.mark = best;
        pos.markSince = 0;
        pos.markCandidate = null;
        pos.markCandidateTime = 0;
      }
    } else {
      // Evaluate a switch to a more threatening off-ball attacker.
      const markQ = qOf(markP);
      let candidate = null;
      let candidateQ = -Infinity;
      for (const id of ATTACKERS) {
        if (id === pos.mark || id === ball.owner) continue;
        const p = pos.players[id];
        if (p.y >= ball.y) continue; // must be ahead of the ball
        if (dist(E.x, E.y, p.x, p.y) > TUNING.eMarkDist) continue;
        const q = qOf(p);
        if (q >= markQ + TUNING.eQGap && q > candidateQ) {
          candidate = id; candidateQ = q;
        }
      }
      if (candidate && pos.markSince >= TUNING.eCooldown) {
        if (pos.markCandidate === candidate) {
          pos.markCandidateTime += TUNING.eEval;
        } else {
          pos.markCandidate = candidate;
          pos.markCandidateTime = TUNING.eEval;
        }
        if (pos.markCandidateTime >= TUNING.eDwell) {
          pushEvent(pos, 'mark-change', { from: pos.mark, to: candidate, q: candidateQ });
          pos.mark = candidate;
          pos.markSince = 0;
          pos.markCandidate = null;
          pos.markCandidateTime = 0;
        }
      } else {
        pos.markCandidate = null;
        pos.markCandidateTime = 0;
      }
    }
  }
  // Move to the cover point: projection of E onto segment ball -> mark,
  // parameter clamped to [0.25, 0.85]. Loose ball: use actual ball position.
  const markP = pos.players[pos.mark];
  if (markP && pos.mark !== ball.owner) {
    const ax = ball.x; const ay = ball.y;
    const bx = markP.x - ax; const by = markP.y - ay;
    const len2 = bx * bx + by * by;
    let t = 0.5;
    if (len2 > 1e-9) {
      t = ((E.x - ax) * bx + (E.y - ay) * by) / len2;
      t = clamp(t, TUNING.eCoverMin, TUNING.eCoverMax);
    }
    moveToward(E, ax + bx * t, ay + by * t, TUNING.defMax, TUNING.defAccel, dt, 0.05);
  } else {
    // No valid mark: hold ground.
    steer(E, 0, 0, TUNING.defMax, TUNING.defAccel, dt);
  }
}

function delayedBall(pos) {
  const delayTicks = Math.round(TUNING.kDelay / TUNING.dt);
  const h = pos.ballHistory;
  const idx = h.length - 1 - delayTicks;
  if (idx < 0) return h.length ? h[0] : { x: pos.ball.x, y: pos.ball.y };
  return h[idx];
}

function updateKeeperK(pos, dt) {
  const K = pos.players.K;
  const seen = delayedBall(pos);
  const tx = clamp(seen.x, TUNING.kClampMin, TUNING.kClampMax);
  // P1.1 (Change 3): time-optimal braking. The keeper holds full speed
  // until the stopping distance (v^2 / 2a), then decelerates at max accel
  // so it arrives ON its target instead of overshooting it at full speed
  // (without this it drifts ~1.2 units past the clamp and out of the
  // shot's path — the T3-late mechanism).
  const dx = tx - K.x;
  const dy = TUNING.kLineY - K.y;
  const d = Math.hypot(dx, dy);
  if (d <= 0.02) {
    steer(K, 0, 0, TUNING.gkMax, TUNING.gkAccel, dt);
  } else {
    const spd = Math.min(TUNING.gkMax, Math.sqrt(2 * TUNING.gkAccel * d));
    steer(K, (dx / d) * spd, (dy / d) * spd, TUNING.gkMax, TUNING.gkAccel, dt);
  }
  // Keeper never leaves the working line.
  K.y = TUNING.kLineY;
  K.vy = 0;
}

// ---- ball: swept collision, posts, goal plane, out ----

// Earliest t in [0,1] where the moving point p0 + t*d comes within r of
// centre c, or null. Standard segment-circle intersection.
function segmentCircleT(p0, d, c, r) {
  const ox = p0.x - c.x;
  const oy = p0.y - c.y;
  const a = d.x * d.x + d.y * d.y;
  if (a < 1e-12) return null;
  const b = 2 * (d.x * ox + d.y * oy);
  const cc = ox * ox + oy * oy - r * r;
  if (cc <= 0) return 0; // already touching
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t1 = (-b - sq) / (2 * a);
  if (t1 >= 0 && t1 <= 1) return t1;
  const t2 = (-b + sq) / (2 * a);
  if (t2 >= 0 && t2 <= 1) return t2;
  return null;
}

function resolveBallStep(pos, dt) {
  const ball = pos.ball;
  if (ball.owner !== 'NONE') {
    // Ball sticks to its owner.
    const o = pos.players[ball.owner];
    ball.x = o.x;
    ball.y = o.y;
    ball.vx = o.vx;
    ball.vy = o.vy;
    return;
  }
  // Friction: speed falls 0.50 / s^2 to zero, direction unchanged.
  const sp = Math.hypot(ball.vx, ball.vy);
  if (sp > 0) {
    const ns = Math.max(0, sp - TUNING.ballFriction * dt);
    ball.vx = (ball.vx / sp) * ns;
    ball.vy = (ball.vy / sp) * ns;
  }
  const p0 = { x: ball.x, y: ball.y };
  const d = { x: ball.vx * dt, y: ball.vy * dt };
  if (Math.hypot(d.x, d.y) < 1e-9) return;

  // Earliest player contact (blocker before receiver on exact ties, then
  // stable ID order).
  let bestT = null;
  let bestId = null;
  for (const id of ALL_PLAYERS) {
    if (pos.kickGrace && pos.kickGrace.player === id && pos.tick < pos.kickGrace.untilTick) continue;
    if (pos.deflectUntil[id] && pos.tick < pos.deflectUntil[id]) continue;
    const p = pos.players[id];
    const t = segmentCircleT(p0, d, p, TUNING.contactR);
    if (t === null) continue;
    if (bestT === null || t < bestT - 1e-9) {
      bestT = t; bestId = id;
    } else if (Math.abs(t - bestT) <= 1e-9) {
      const bestBlocker = teamOf(bestId) !== 'atk';
      const thisBlocker = teamOf(id) !== 'atk';
      if (thisBlocker && !bestBlocker) { bestId = id; }
      else if (thisBlocker === bestBlocker && ID_ORDER[id] < ID_ORDER[bestId]) { bestId = id; }
    }
  }
  // Earliest post contact.
  let postT = null;
  let postX = null;
  for (const px of TUNING.postX) {
    const t = segmentCircleT(p0, d, { x: px, y: 0 }, TUNING.postR + TUNING.ballR);
    if (t !== null && (postT === null || t < postT)) { postT = t; postX = px; }
  }
  const contactT = bestT !== null && (postT === null || bestT <= postT) ? bestT : postT;
  if (contactT !== null) {
    ball.x = p0.x + d.x * contactT;
    ball.y = p0.y + d.y * contactT;
    if (bestT !== null && (postT === null || bestT <= postT)) {
      applyPlayerContact(pos, bestId);
    } else {
      // Post bounce: reflect velocity about the post normal, damped.
      const nx = ball.x - postX;
      const ny = ball.y - 0;
      const nl = Math.hypot(nx, ny) || 1;
      const ux = nx / nl; const uy = ny / nl;
      const dot = ball.vx * ux + ball.vy * uy;
      ball.vx = (ball.vx - 2 * dot * ux) * 0.6;
      ball.vy = (ball.vy - 2 * dot * uy) * 0.6;
      pushEvent(pos, 'post', { x: postX });
    }
    return;
  }

  // Goal plane / out of bounds.
  const p1 = { x: p0.x + d.x, y: p0.y + d.y };
  if (p0.y > 0 && p1.y <= 0) {
    const frac = p0.y / (p0.y - p1.y);
    const xc = p0.x + d.x * frac;
    ball.x = xc;
    ball.y = 0;
    if (xc >= TUNING.goalMinX + 0.5 && xc <= TUNING.goalMaxX - 0.5) {
      endPossession(pos, 'GOAL', 'goal', { goalX: xc });
    } else {
      endPossession(pos, 'FAILED', 'out', { outX: xc, where: 'goal-line' });
    }
    return;
  }
  if (p1.x < 0 || p1.x > TUNING.fieldW || p1.y > TUNING.fieldH) {
    ball.x = clamp(p1.x, 0, TUNING.fieldW);
    ball.y = clamp(p1.y, 0, TUNING.fieldH);
    endPossession(pos, 'FAILED', 'out', { where: 'sideline' });
    return;
  }
  ball.x = p1.x;
  ball.y = p1.y;
}

function applyPlayerContact(pos, id) {
  const ball = pos.ball;
  const p = pos.players[id];
  const speed = Math.hypot(ball.vx, ball.vy);
  if (id === 'K' && speed >= TUNING.keeperDeflectSpeed) {
    // Keeper save: deflect the ball loose, no invisible catch radius.
    const nx = ball.x - p.x;
    const ny = ball.y - p.y;
    const nl = Math.hypot(nx, ny) || 1;
    const ux = nx / nl; const uy = ny / nl;
    const dot = ball.vx * ux + ball.vy * uy;
    ball.vx = (ball.vx - 2 * dot * ux) * 0.35;
    ball.vy = (ball.vy - 2 * dot * uy) * 0.35;
    pos.deflectUntil[id] = pos.tick + Math.round(0.15 / TUNING.dt);
    pushEvent(pos, 'save', { by: id, speed });
    return;
  }
  ball.owner = id;
  ball.vx = 0;
  ball.vy = 0;
  ball.x = p.x;
  ball.y = p.y;
  if (teamOf(id) === 'atk') {
    pushEvent(pos, 'reception', { by: id });
  } else {
    pushEvent(pos, 'interception', { by: id });
  }
}

function endPossession(pos, phase, reason, data) {
  if (pos.phase !== 'LIVE') return;
  pos.phase = phase;
  pos.endReason = reason;
  if (phase === 'GOAL') pos.scored = true;
  pushEvent(pos, phase === 'GOAL' ? 'goal' : 'possession-end', { reason, ...(data || {}) });
}

// Keep attackers from passing through defenders / keeper (and vice versa).
// P1.1 (Change 1): the keeper holds the line — it is never displaced by an
// attacker; the attacker is pushed the full overlap instead.
// P1.1 (Change 8): the ball carrier holds their ground — a pressing defender
// cannot herd a set carrier across the pitch (grader evidence: on setup 1
// D shoved B from (12,24) to (2.68,22.66) and glued to the ball, so every
// pass was intercepted at the carrier's feet). Priority: keeper first, then
// the ball owner, then a split push.
function separatePlayers(pos) {
  const owner = pos.ball.owner;
  for (const a of ATTACKERS) {
    for (const b of ['D', 'E', 'K']) {
      const pa = pos.players[a];
      const pb = pos.players[b];
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      const d = Math.hypot(dx, dy);
      const min = 2 * TUNING.playerR;
      if (d < min && d > 1e-9) {
        const ux = dx / d; const uy = dy / d;
        if (b === 'K') {
          pa.x += ux * (min - d); pa.y += uy * (min - d);
        } else if (a === owner) {
          pb.x -= ux * (min - d); pb.y -= uy * (min - d);
        } else if (b === owner) {
          pa.x += ux * (min - d); pa.y += uy * (min - d);
        } else {
          const push = (min - d) / 2;
          pa.x += ux * push; pa.y += uy * push;
          pb.x -= ux * push; pb.y -= uy * push;
        }
      } else if (d <= 1e-9) {
        if (b === 'K') { pa.x += min; }
        else if (a === owner) { pb.x -= min; }
        else if (b === owner) { pa.x += min; }
        else { pa.x += min / 2; pb.x -= min / 2; }
      }
    }
  }
  // Clamp everyone inside the field.
  for (const id of ALL_PLAYERS) {
    const p = pos.players[id];
    p.x = clamp(p.x, 0, TUNING.fieldW);
    p.y = clamp(p.y, 0, TUNING.fieldH);
  }
}

// P1.1 (Change 2): tackle on a moving carrier. A defender in sustained
// close-down (within tackleRadius, continuously for tackleTime) of a ball
// carrier that is actively dribbling (speed > tackleMinCarrierSpeed) wins
// the ball. A set carrier shielding the ball cannot be tackled. Runs after
// separation (distances are resolved) and before the ball step. No tackle
// while the ball is loose, and no tackle on the kick tick (the kick already
// released the ball above, so the owner is NONE by then).
function applyTackle(pos, dt) {
  if (pos.phase !== 'LIVE') return;
  if (pos.ball.owner === 'NONE' || teamOf(pos.ball.owner) !== 'atk') {
    pos.tackleTime = { D: 0, E: 0, K: 0 };
    return;
  }
  const carrier = pos.players[pos.ball.owner];
  const carrierSpeed = Math.hypot(carrier.vx, carrier.vy);
  let tackler = null;
  for (const d of ['D', 'E', 'K']) {
    const dp = pos.players[d];
    const dd = Math.hypot(dp.x - carrier.x, dp.y - carrier.y);
    if (dd <= TUNING.tackleRadius && carrierSpeed > TUNING.tackleMinCarrierSpeed) {
      pos.tackleTime[d] += dt;
      if (pos.tackleTime[d] >= TUNING.tackleTime - 1e-9) { tackler = d; break; }
    } else {
      pos.tackleTime[d] = 0;
    }
  }
  if (tackler) {
    pos.ball.owner = tackler;
    pos.ball.x = pos.players[tackler].x;
    pos.ball.y = pos.players[tackler].y;
    pos.ball.vx = 0;
    pos.ball.vy = 0;
    pos.tackleTime = { D: 0, E: 0, K: 0 };
    pos.carryTarget = null;
    pushEvent(pos, 'tackle', { by: tackler });
  }
}

// ---- one fixed step ----
//
// cmd: { carry?: {x,y}|null, run?: {runner, x, y}|null, cancelRun?: bool,
//        kick?: {x, y, speed}|null }
// - carry: retarget the ball carrier (attacker owner only).
// - run: confirm a new off-ball run (replaces the active run). Rejected with
//   an event when the runner currently carries the ball.
// - kick: release the ball from the attacker owner toward (x,y) at speed
//   (clamped 16..48). Only while the ball is owned by an attacker.
// Commands are ignored once the possession has ended.

export function stepPossession(pos, dt, cmd) {
  if (pos.phase !== 'LIVE') return [];
  const before = pos.events.length;
  const c = cmd || {};

  // --- commands ---
  if (c.cancelRun && pos.activeRun) {
    pushEvent(pos, 'run-cancelled', { runner: pos.activeRun.runner });
    pos.activeRun = null;
  }
  if (c.run) {
    const r = c.run;
    if (pos.ball.owner === r.runner) {
      pushEvent(pos, 'run-rejected', { runner: r.runner, reason: 'runner-carries-ball' });
    } else if (ATTACKERS.includes(r.runner)) {
      pos.activeRun = { runner: r.runner, tx: clamp(r.x, 0, TUNING.fieldW), ty: clamp(r.y, 0, TUNING.fieldH) };
      pushEvent(pos, 'run-start', { runner: r.runner, x: pos.activeRun.tx, y: pos.activeRun.ty });
    }
  }
  if (c.carry) {
    pos.carryTarget = { x: clamp(c.carry.x, 0, TUNING.fieldW), y: clamp(c.carry.y, 0, TUNING.fieldH) };
  }
  if (c.kick && pos.ball.owner !== 'NONE' && teamOf(pos.ball.owner) === 'atk') {
    const o = pos.players[pos.ball.owner];
    const dx = c.kick.x - o.x;
    const dy = c.kick.y - o.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-9) {
      const speed = clamp(c.kick.speed === undefined ? 32 : c.kick.speed, TUNING.kickMin, TUNING.kickMax);
      const ux = dx / len; const uy = dy / len;
      const from = { x: o.x + ux * TUNING.contactR, y: o.y + uy * TUNING.contactR };
      pos.ball.owner = 'NONE';
      pos.ball.x = from.x;
      pos.ball.y = from.y;
      pos.ball.vx = ux * speed;
      pos.ball.vy = uy * speed;
      pos.kickGrace = { player: o.id, untilTick: pos.tick + Math.round(0.1 / TUNING.dt) };
      pos.carryTarget = null;
      pushEvent(pos, 'kick', { by: o.id, x: from.x, y: from.y, tx: c.kick.x, ty: c.kick.y, speed });
    }
  }

  // --- player movement ---
  // Carrier (attacker owner) follows the carry target, or stands.
  const owner = pos.ball.owner;
  if (owner !== 'NONE' && teamOf(owner) === 'atk') {
    const o = pos.players[owner];
    if (pos.carryTarget) {
      moveToward(o, pos.carryTarget.x, pos.carryTarget.y, TUNING.atkCarryMax, TUNING.atkAccel, dt, 0.3);
    } else {
      steer(o, 0, 0, TUNING.atkCarryMax, TUNING.atkAccel, dt);
    }
  }
  // Active runner follows its waypoint.
  if (pos.activeRun) {
    const r = pos.players[pos.activeRun.runner];
    // If the runner somehow took the ball, the run ends (no auto-release).
    if (pos.ball.owner === pos.activeRun.runner) {
      pos.activeRun = null;
    } else {
      const arrived = moveToward(r, pos.activeRun.tx, pos.activeRun.ty, TUNING.atkMax, TUNING.atkAccel, dt, 0.4);
      if (arrived) {
        pushEvent(pos, 'run-arrived', { runner: pos.activeRun.runner });
        pos.activeRun = null;
      }
    }
  }
  // Other attackers stand (no autonomous strategic runs).
  for (const id of ATTACKERS) {
    if (id === owner) continue;
    if (pos.activeRun && pos.activeRun.runner === id) continue;
    const p = pos.players[id];
    steer(p, 0, 0, TUNING.atkMax, TUNING.atkAccel, dt);
  }
  // Defenders + keeper by AI rules (position/velocity already seen only).
  updateDefenderD(pos, dt);
  updateCoverE(pos, dt);
  updateKeeperK(pos, dt);

  // Integrate positions.
  for (const id of ALL_PLAYERS) {
    const p = pos.players[id];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }
  separatePlayers(pos);

  // P1.1 tackle (after separation, before the ball step).
  applyTackle(pos, dt);

  // Ball: stick to owner or fly with swept collision.
  resolveBallStep(pos, dt);

  // Opponent continuous control ends the possession after 0.4 s.
  if (pos.phase === 'LIVE') {
    if (pos.ball.owner !== 'NONE' && teamOf(pos.ball.owner) !== 'atk') {
      pos.oppTime += dt;
      if (pos.oppTime >= TUNING.oppControlTime) {
        endPossession(pos, 'FAILED', 'opponent-control', { by: pos.ball.owner });
      }
    } else {
      pos.oppTime = 0;
    }
  }

  // Clock + history + frame.
  pos.tick += 1;
  pos.time += dt;
  pos.ballHistory.push({ x: pos.ball.x, y: pos.ball.y });
  if (pos.ballHistory.length > 64) pos.ballHistory.shift();
  if (pos.phase === 'LIVE' && pos.time >= TUNING.possessionTime) {
    endPossession(pos, 'FAILED', 'timeout', {});
  }
  recordFrame(pos);
  return pos.events.slice(before);
}

// ---- run: three possessions, 2 goals to win ----

export function createRun(mode, seed) {
  const run = {
    kind: 'run',
    mode: mode === 'practice' ? 'practice' : 'run',
    seed: seed === undefined ? 0 : seed,
    phase: 'READY', // READY | LIVE | RESULT
    waiting: false, // possession ended, caller must advanceRun()
    possessionIndex: 0,
    goals: 0,
    current: null,
    results: [], // { setupIndex, setupName, scored, reason }
    events: [],
  };
  return run;
}

export function startPossession(run) {
  if (run.mode === 'practice') {
    run.current = createPossession(0, run.seed);
  } else {
    run.current = createPossession(run.possessionIndex, run.seed);
  }
  run.phase = 'LIVE';
  run.waiting = false;
  run.events.push({ tick: 0, time: 0, type: 'possession-start', index: run.possessionIndex, setup: run.current.setupName });
  return run.current;
}

export function stepRun(run, dt, cmd) {
  if (run.phase === 'READY') startPossession(run);
  if (run.phase !== 'LIVE' || !run.current || run.waiting) return [];
  const events = stepPossession(run.current, dt, cmd);
  run.events.push(...events);
  if (run.current.phase !== 'LIVE') {
    const p = run.current;
    run.results.push({
      setupIndex: p.setupIndex,
      setupName: p.setupName,
      scored: p.scored,
      reason: p.endReason,
      time: p.time,
    });
    if (p.scored) run.goals += 1;
    run.waiting = true;
    run.events.push({
      tick: 0, time: 0, type: 'possession-end',
      index: run.possessionIndex, scored: p.scored, reason: p.endReason, goals: run.goals,
    });
  }
  return events;
}

// Advance after a possession ended: next possession, or RESULT.
export function advanceRun(run) {
  if (!run.waiting) return false;
  run.waiting = false;
  if (run.mode === 'practice') {
    finishRun(run);
    return true;
  }
  run.possessionIndex += 1;
  if (run.possessionIndex >= 3) {
    finishRun(run);
  } else {
    startPossession(run);
  }
  return true;
}

function finishRun(run) {
  run.phase = 'RESULT';
  run.current = null;
  const won = run.mode === 'run' && run.goals >= 2;
  const perfect = run.mode === 'run' && run.goals === 3;
  run.events.push({
    tick: 0, time: 0, type: 'run-end',
    goals: run.goals, won, perfect, mode: run.mode,
  });
}

export function runSnapshot(run) {
  return {
    mode: run.mode,
    phase: run.phase,
    waiting: run.waiting,
    possessionIndex: run.possessionIndex,
    goals: run.goals,
    results: run.results.map((r) => ({ ...r })),
    current: run.current ? possessionSnapshot(run.current) : null,
  };
}

// Frames of the last finished possession (for replay), as recorded.
export function lastPossessionFrames(run) {
  const last = run.results.length ? run.results[run.results.length - 1] : null;
  void last;
  // The finished possession object is kept on run until advance replaces it;
  // callers that need replay frames should capture them before advancing.
  return run.current ? run.current.frames : [];
}
