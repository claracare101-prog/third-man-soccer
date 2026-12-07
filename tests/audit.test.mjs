// THIRD MAN — dominance audit (P1.0 / BUILD-BRIEF-POST-OPEN §3).
//
// Five fixed recipes, none of which reads the opponents (no D/E/K
// positions, no defender state): they condition only on the attacker's own
// players, the ball owner and sim events. Each recipe runs on all three
// setups, seeds 0-4, at most one 25 s possession per seed, same tuning.
//
// Recipes (fixed):
//   direct       — shoot at once to (24|30|36, 0) by seed, speed 32.
//   pass-spam    — cycle A->B->C->A, first release after control, speed 32.
//   carry-straight — carry straight to (30,2), then shoot (30,0) speed 32.
//   carry-circular — carry (12,24)->(30,36)->(48,24)->(30,12), then shoot.
//   camping     — run B to (30,2); the carrier then passes to the camper,
//                  who shoots (30,0) speed 32 on reception.
//
// Gate: if one recipe scores >= 4/5 on EVERY setup, the dominance gate
// HOLDS (the gate test fails). Otherwise the limited audit passes — which
// is not proof that no other exploit exists.
// Summary JSON: evidence/traces/audit-dominansi.json

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPossession, stepPossession, possessionSnapshot } from '../src/sim.js';
import { DT, writeTrace, fmt } from './helpers.mjs';

const SEEDS = [0, 1, 2, 3, 4];
// One 25 s possession = 1500 ticks; a few extra ticks let the timeout
// itself resolve (float accumulation can leave time a hair under 25.0 at
// exactly tick 1500) without starting a second possession.
const MAX_TICKS = 1510;
const summary = { recipes: {}, gate: null };

// Drive one possession with a controller. The controller sees only the
// possession snapshot and new events (own-team state); it never reads
// defender positions. Returns { scored, reason, time }.
function runRecipe(setupIndex, seed, controller) {
  const pos = createPossession(setupIndex, seed);
  let guard = 0;
  while (pos.phase === 'LIVE' && guard++ < MAX_TICKS) {
    const cmd = controller(pos) || {};
    stepPossession(pos, DT, cmd);
  }
  return { scored: pos.scored, reason: pos.endReason, time: +pos.time.toFixed(3) };
}

function ownerIsAttacker(pos) {
  return ['A', 'B', 'C'].includes(pos.ball.owner);
}

// --- recipe controllers (fixed, no opponent reads) ---

function directShot(aimX) {
  let done = false;
  return (pos) => {
    if (!done && pos.tick === 0) {
      done = true;
      return { kick: { x: aimX, y: 0, speed: 32 } };
    }
    return {};
  };
}

function passSpam() {
  const NEXT = { A: 'B', B: 'C', C: 'A' };
  let pending = null;
  let handledTick = -1;
  let kickedFirst = false;
  return (pos) => {
    // First release after control: A owns the ball from the setup.
    if (!kickedFirst && pos.tick === 0 && pos.ball.owner === 'A') {
      kickedFirst = true;
      const b = pos.players.B;
      return { kick: { x: b.x, y: b.y, speed: 32 } };
    }
    // On each reception by an attacker, release to the next in the cycle.
    for (let i = pos.events.length - 1; i >= 0; i--) {
      const e = pos.events[i];
      if (e.type === 'reception' && e.tick > handledTick && NEXT[e.by]) {
        handledTick = e.tick;
        pending = NEXT[e.by];
        break;
      }
    }
    if (pending && ownerIsAttacker(pos)) {
      const t = pos.players[pending];
      pending = null;
      return { kick: { x: t.x, y: t.y, speed: 32 } };
    }
    return {};
  };
}

function carryStraight() {
  let shot = false;
  return (pos) => {
    if (!ownerIsAttacker(pos)) return {};
    const p = pos.players[pos.ball.owner];
    if (!shot && Math.hypot(p.x - 30, p.y - 2) <= 0.5) {
      shot = true;
      return { kick: { x: 30, y: 0, speed: 32 } };
    }
    return { carry: { x: 30, y: 2 } };
  };
}

function carryCircular() {
  const wps = [[12, 24], [30, 36], [48, 24], [30, 12]];
  let idx = 0;
  let shot = false;
  return (pos) => {
    if (!ownerIsAttacker(pos)) return {};
    const p = pos.players[pos.ball.owner];
    if (idx >= wps.length) {
      if (!shot) {
        shot = true;
        return { kick: { x: 30, y: 0, speed: 32 } };
      }
      return {};
    }
    const [wx, wy] = wps[idx];
    if (Math.hypot(p.x - wx, p.y - wy) <= 0.5) {
      idx++;
      return {};
    }
    return { carry: { x: wx, y: wy } };
  };
}

function camping() {
  let phase = 'run'; // run -> pass -> wait -> done
  return (pos) => {
    if (phase === 'run') {
      if (pos.tick === 0) return { run: { runner: 'B', x: 30, y: 2 } };
      if (pos.events.some((e) => e.type === 'run-arrived' && e.runner === 'B')) phase = 'pass';
      else if (pos.time >= 5) phase = 'pass'; // fixed fallback, not opponent-based
      else return {};
    }
    if (phase === 'pass') {
      if (ownerIsAttacker(pos) && pos.ball.owner !== 'B') {
        phase = 'wait';
        const b = pos.players.B;
        return { kick: { x: b.x, y: b.y, speed: 32 } };
      }
      return {};
    }
    if (phase === 'wait') {
      if (pos.events.some((e) => e.type === 'reception' && e.by === 'B')) {
        phase = 'done';
        return { kick: { x: 30, y: 0, speed: 32 } };
      }
      return {};
    }
    return {};
  };
}

const RECIPES = [
  { name: 'direct', make: (seed) => directShot([24, 30, 36][seed % 3]) },
  { name: 'pass-spam', make: () => passSpam() },
  { name: 'carry-straight', make: () => carryStraight() },
  { name: 'carry-circular', make: () => carryCircular() },
  { name: 'camping', make: () => camping() },
];

for (const recipe of RECIPES) {
  test(`audit: ${recipe.name} on all setups (seeds 0-4)`, () => {
    const perSetup = [];
    for (let setup = 0; setup < 3; setup++) {
      const runs = [];
      let goals = 0;
      for (const seed of SEEDS) {
        const r = runRecipe(setup, seed, recipe.make(seed));
        goals += r.scored ? 1 : 0;
        runs.push({ seed, scored: r.scored, reason: r.reason, time: r.time });
      }
      perSetup.push({ setup, goals, of: SEEDS.length, runs });
    }
    summary.recipes[recipe.name] = { perSetup };
  });
}

test('audit: dominance gate verdict', () => {
  const tripped = [];
  for (const [name, data] of Object.entries(summary.recipes)) {
    const all = data.perSetup.every((s) => s.goals >= 4);
    data.dominantEverywhere = all;
    if (all) tripped.push(name);
  }
  summary.gate = tripped.length === 0
    ? 'PASS (limited audit): no fixed recipe without reading the opponent scores >=4/5 on EVERY setup'
    : `HOLD: recipe(s) ${tripped.join(', ')} score >=4/5 on every setup`;
  summary.verdict = tripped.length === 0 ? 'PASS' : 'HOLD';
  // Notable partial dominance, recorded even though the formal gate (every
  // setup) does not trip: a recipe that scores 5/5 on two of three setups
  // is a real finding, not a pass on the merits.
  summary.partialDominance = [];
  for (const [name, data] of Object.entries(summary.recipes)) {
    const strong = data.perSetup.filter((s) => s.goals >= 4).map((s) => s.setup);
    if (strong.length > 0 && strong.length < 3) {
      summary.partialDominance.push({ recipe: name, setupsAtLeast4of5: strong });
    }
  }
  writeTrace('audit-dominansi.json', summary);
  for (const [name, data] of Object.entries(summary.recipes)) {
    // eslint-disable-next-line no-console
    console.log(
      `audit ${name}: ${data.perSetup.map((s) => `setup${s.setup} ${s.goals}/5`).join(', ')}`,
    );
  }
  assert.deepEqual(
    tripped,
    [],
    `dominance gate HOLD: recipe(s) ${tripped.join(', ')} score >=4/5 on every setup`,
  );
});
