// THIRD MAN — sim unit tests, chosen against risks, not by enumerating
// constants. Written fresh from the P1.0 prose spec + amendment P1.1.
// Risks covered: one ball / one owner; swept collision (fast ball must not
// tunnel through a player or a post); goal-plane geometry (a goal only when
// the whole ball crosses between the posts); opponent 0.4 s control vs a
// momentary deflection; no double score; 25 s clock; reset/replay
// non-mutation; seed determinism; kick speed clamp; run rejected while
// carrying; P1.1 tackle (moving carrier only, never a set carrier, never
// on the kick tick).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUNING,
  createPossession,
  placePossession,
  stepPossession,
  possessionSnapshot,
  createRun,
  startPossession,
  stepRun,
  advanceRun,
  runSnapshot,
} from '../src/sim.js';
import { DT, dist, clonePos } from './helpers.mjs';

const IDS = ['A', 'B', 'C', 'D', 'E', 'K'];

// Drive a possession with a per-tick command function until it ends or the
// tick cap is hit. Returns the events produced.
function drive(pos, cmdFn, maxTicks = 1500) {
  const events = [];
  for (let i = 0; i < maxTicks && pos.phase === 'LIVE'; i++) {
    events.push(...stepPossession(pos, DT, cmdFn ? cmdFn(pos, i) : {}));
  }
  return events;
}

// A quiet corner setup for collision geometry: everyone far apart except
// the two players named, so only the intended contact can happen.
function quietPos(ownerPos, otherPos, owner = 'A') {
  const pos = createPossession(0, 0);
  placePossession(pos, {
    pos: {
      A: ownerPos.A || { x: 30, y: 40 },
      B: otherPos.B || { x: 55, y: 44 },
      C: otherPos.C || { x: 5, y: 44 },
      D: otherPos.D || { x: 55, y: 5 },
      E: otherPos.E || { x: 5, y: 5 },
      K: otherPos.K || { x: 30, y: 1 },
    },
    owner,
    mark: 'C',
  });
  return pos;
}

test('one ball, one owner: owner is always a single player or NONE, ball sticks to owner', () => {
  for (let setup = 0; setup < 3; setup++) {
    const pos = createPossession(setup, setup);
    const script = [
      { at: 0, kick: { x: 12, y: 24, speed: 32 } },
      { at: 0.6, run: { runner: 'A', x: 30, y: 8 } },
      { at: 3.0, kick: { x: 48, y: 16, speed: 32 } },
      { at: 4.2, kick: { x: 24, y: 0, speed: 48 } },
    ];
    for (let i = 0; i < 1500 && pos.phase === 'LIVE'; i++) {
      const t = pos.time;
      const cmd = {};
      for (const a of script) {
        if (Math.abs(a.at - t) < DT / 2) {
          if (a.kick) cmd.kick = a.kick;
          if (a.run) cmd.run = a.run;
        }
      }
      stepPossession(pos, DT, cmd);
      const snap = possessionSnapshot(pos);
      assert.ok(
        [...IDS, 'NONE'].includes(snap.ball.owner),
        `setup ${setup} tick ${pos.tick}: owner ${snap.ball.owner} is not a player/NONE`,
      );
      if (snap.ball.owner !== 'NONE') {
        const o = snap.players[snap.ball.owner];
        assert.ok(
          Math.abs(snap.ball.x - o.x) < 1e-9 && Math.abs(snap.ball.y - o.y) < 1e-9,
          `setup ${setup} tick ${pos.tick}: owned ball is not on its owner`,
        );
      }
      // Every recorded frame carries exactly one owner value.
      const f = pos.frames[pos.frames.length - 1];
      assert.ok([...IDS, 'NONE'].includes(f[15]), `frame owner ${f[15]} invalid`);
    }
  }
});

test('swept collision: a 48 u/s ball cannot tunnel through a player in its path', () => {
  const pos = quietPos({ A: { x: 30, y: 40 } }, { B: { x: 30, y: 20 } });
  // B stands still directly in the shot line; D/E/K are far away.
  const events = drive(pos, (p, i) => (i === 0 ? { kick: { x: 30, y: 20, speed: 48 } } : {}), 120);
  const reception = events.find((e) => e.type === 'reception');
  assert.ok(reception, 'fast ball must be received, not pass through B');
  assert.equal(reception.by, 'B');
  // Before reception, no frame shows the ball beyond B by more than the
  // contact radius along the shot direction.
  const recTick = reception.tick;
  for (const f of pos.frames) {
    if (f[0] >= recTick) break;
    const ballY = f[14];
    assert.ok(ballY >= 20 - TUNING.contactR - 1e-9,
      `ball tunnelled past B: frame tick ${f[0]} ballY ${ballY}`);
  }
});

test('swept collision: a fast ball grazing a post deflects, it does not pass through', () => {
  // Aim at (23.4, 0) from (30, 20): the ball path ends 0.4 from the left
  // post centre, inside the post+ball radius (0.5), so it must hit the post.
  const pos = quietPos({ A: { x: 30, y: 20 } }, { K: { x: 55, y: 1 } });
  const events = drive(pos, (p, i) => (i === 0 ? { kick: { x: 23.4, y: 0, speed: 48 } } : {}), 120);
  assert.ok(events.some((e) => e.type === 'post'), 'ball grazing the post must emit a post event');
  assert.ok(!events.some((e) => e.type === 'goal'), 'post graze must not be a goal');
});

test('goal-plane: goal only when the ball centre crosses between the posts (23.5..36.5)', () => {
  const cases = [
    { aim: { x: 23.6, y: 0 }, goal: true, label: '23.6 just inside left post' },
    { aim: { x: 36.4, y: 0 }, goal: true, label: '36.4 just inside right post' },
    { aim: { x: 20, y: 0 }, goal: false, label: '20.0 outside the mouth' },
    { aim: { x: 40, y: 0 }, goal: false, label: '40.0 outside the mouth' },
  ];
  for (const c of cases) {
    const pos = quietPos({ A: { x: 30, y: 20 } }, { K: { x: 55, y: 1 } });
    const events = drive(pos, (p, i) => (i === 0 ? { kick: { x: c.aim.x, y: c.aim.y, speed: 48 } } : {}), 180);
    const goal = events.find((e) => e.type === 'goal');
    assert.equal(Boolean(goal), c.goal, `${c.label}: goal=${Boolean(goal)}, expected ${c.goal}`);
    if (!c.goal) {
      assert.equal(pos.endReason, 'out', `${c.label}: expected out, got ${pos.endReason}`);
    }
  }
});

test('goal-plane: a shot out of the side ends the possession as out (sideline)', () => {
  const pos = quietPos({ A: { x: 30, y: 24 } }, { D: { x: 55, y: 5 }, E: { x: 5, y: 5 } });
  const events = drive(pos, (p, i) => (i === 0 ? { kick: { x: -10, y: 24, speed: 32 } } : {}), 300);
  assert.equal(pos.phase, 'FAILED');
  assert.equal(pos.endReason, 'out');
  assert.ok(events.some((e) => e.type === 'possession-end' && e.where === 'sideline'));
  assert.ok(!events.some((e) => e.type === 'goal'));
});

test('keeper: fast shot (>=24) is deflected loose, slow shot is caught', () => {
  // Fast: K deflects; check the state on the save tick itself, before the
  // loose ball can roll into anyone else.
  const fast = quietPos({ A: { x: 30, y: 10 } }, { K: { x: 30, y: 1 } });
  let save = null;
  for (let i = 0; i < 60 && !save; i++) {
    const evs = stepPossession(fast, DT, i === 0 ? { kick: { x: 30, y: 0, speed: 48 } } : {});
    save = evs.find((e) => e.type === 'save') || null;
  }
  assert.ok(save, 'fast shot at the keeper must produce a save event');
  assert.equal(save.by, 'K');
  assert.equal(fast.ball.owner, 'NONE', 'deflected ball must be loose, not keeper possession');
  assert.equal(fast.phase, 'LIVE', 'a momentary deflection must not end the possession');

  // Slow: K catches; check on the catch tick itself.
  const slow = quietPos({ A: { x: 30, y: 10 } }, { K: { x: 30, y: 1 } });
  let caught = null;
  for (let i = 0; i < 60 && !caught; i++) {
    const evs = stepPossession(slow, DT, i === 0 ? { kick: { x: 30, y: 0, speed: 16 } } : {});
    caught = evs.find((e) => e.type === 'interception' && e.by === 'K') || null;
  }
  assert.ok(caught, 'slow shot at the keeper must be caught (interception by K)');
  assert.equal(slow.ball.owner, 'K');
});

test('opponent control: interception ends the possession after 0.4 s, not instantly', () => {
  const pos = createPossession(0, 0);
  placePossession(pos, {
    pos: {
      A: { x: 30, y: 34 }, B: { x: 12, y: 24 }, C: { x: 48, y: 44 },
      D: { x: 21, y: 29 }, E: { x: 5, y: 5 }, K: { x: 30, y: 1 },
    },
    owner: 'A',
    mark: 'C',
  });
  const events = drive(pos, (p, i) => (i === 0 ? { kick: { x: 12, y: 24, speed: 32 } } : {}), 300);
  const icept = events.find((e) => e.type === 'interception');
  assert.ok(icept, 'D must intercept the A->B pass');
  assert.equal(icept.by, 'D');
  const end = events.find((e) => e.type === 'possession-end');
  assert.ok(end, 'possession must end after opponent control');
  assert.equal(end.reason, 'opponent-control');
  const gap = end.time - icept.time;
  assert.ok(
    gap >= TUNING.oppControlTime - 2 * DT && gap <= TUNING.oppControlTime + 2 * DT,
    `opponent-control delay ${gap.toFixed(3)} s, expected 0.40 s +/-2 ticks`,
  );
});

test('no double score: one goal per possession, stepping after the goal is a no-op', () => {
  const run = createRun('run', 0);
  startPossession(run);
  // Point-blank goal: A at (30,3), keeper parked far to the side.
  placePossession(run.current, {
    pos: {
      A: { x: 30, y: 3 }, B: { x: 12, y: 24 }, C: { x: 48, y: 16 },
      D: { x: 30, y: 26 }, E: { x: 30, y: 20 }, K: { x: 55, y: 1 },
    },
    owner: 'A',
    mark: 'C',
  });
  const allEvents = [];
  for (let i = 0; i < 120 && run.phase === 'LIVE' && !run.waiting; i++) {
    allEvents.push(...stepRun(run, DT, i === 0 ? { kick: { x: 30, y: 0, speed: 32 } } : {}));
  }
  assert.ok(allEvents.some((e) => e.type === 'goal'), 'the point-blank shot must score');
  assert.equal(run.current.scored, true);
  assert.equal(run.goals, 1, 'run must count exactly one goal');
  assert.equal(run.waiting, true, 'run must wait for advance after the possession');
  assert.deepEqual(
    stepRun(run, DT, { kick: { x: 30, y: 0, speed: 48 } }),
    [],
    'stepRun while waiting must produce no events',
  );
  const before = JSON.stringify(possessionSnapshot(run.current));
  assert.deepEqual(
    stepPossession(run.current, DT, { kick: { x: 30, y: 0, speed: 48 } }),
    [],
    'stepping a finished possession must produce no events',
  );
  assert.equal(
    JSON.stringify(possessionSnapshot(run.current)),
    before,
    'finished possession state must not mutate',
  );
  advanceRun(run);
  assert.equal(run.goals, 1, 'goals must stay 1 after advancing');
});

test('clock: an untouched possession times out at 25 s of sim time', () => {
  const pos = createPossession(0, 0);
  drive(pos, () => ({}), 1600);
  assert.equal(pos.phase, 'FAILED');
  assert.equal(pos.endReason, 'timeout');
  assert.ok(
    pos.time >= TUNING.possessionTime - 2 * DT && pos.time <= TUNING.possessionTime + 2 * DT,
    `timeout at ${pos.time.toFixed(3)} s, expected 25 s +/-2 ticks`,
  );
});

test('reset/replay is non-mutating: same setup + same command schedule replays identically', () => {
  const schedule = (pos) => {
    const t = pos.time;
    if (Math.abs(t - 0) < DT / 2) return { kick: { x: 12, y: 24, speed: 32 } };
    if (Math.abs(t - 0.6) < DT / 2) return { run: { runner: 'A', x: 30, y: 8 } };
    if (Math.abs(t - 3.0) < DT / 2) return { kick: { x: 48, y: 16, speed: 32 } };
    return {};
  };
  const runOnce = () => {
    const pos = createPossession(0, 0);
    const events = drive(pos, schedule, 600);
    return { events, frames: pos.frames, snapshot: possessionSnapshot(pos) };
  };
  const first = runOnce();
  const second = runOnce();
  assert.deepEqual(second.events, first.events, 'replayed event log must be identical');
  assert.deepEqual(second.frames, first.frames, 'replayed frames must be identical');
  assert.deepEqual(second.snapshot, first.snapshot, 'replayed final state must be identical');
  // A clone stepped with the same schedule also reproduces the original.
  const orig = createPossession(0, 0);
  drive(orig, schedule, 600);
  const cloned = clonePos(createPossession(0, 0));
  drive(cloned, schedule, 600);
  assert.deepEqual(cloned.frames, orig.frames, 'cloned possession must replay identically');
});

test('seed consistency: same seed gives an identical event log; other seeds stay deterministic', () => {
  const schedule = (pos) => {
    const t = pos.time;
    if (Math.abs(t - 0) < DT / 2) return { kick: { x: 12, y: 24, speed: 32 } };
    if (Math.abs(t - 0.6) < DT / 2) return { run: { runner: 'A', x: 30, y: 8 } };
    return {};
  };
  const runSeed = (seed) => {
    const pos = createPossession(1, seed);
    return drive(pos, schedule, 300);
  };
  assert.deepEqual(runSeed(0), runSeed(0), 'seed 0 must replay identically');
  assert.deepEqual(runSeed(7), runSeed(7), 'seed 7 must replay identically');
  // Seeds do not change the sim today (no randomness is consumed), but the
  // determinism property itself is what this test pins down.
  assert.deepEqual(runSeed(3), runSeed(3), 'seed 3 must replay identically');
});

test('kick clamp: release speed is clamped to 16..48', () => {
  const cases = [
    { speed: 5, expect: 16 },
    { speed: 16, expect: 16 },
    { speed: 32, expect: 32 },
    { speed: 48, expect: 48 },
    { speed: 100, expect: 48 },
  ];
  for (const c of cases) {
    const pos = quietPos({ A: { x: 30, y: 40 } }, {});
    const events = stepPossession(pos, DT, { kick: { x: 30, y: 10, speed: c.speed } });
    const kick = events.find((e) => e.type === 'kick');
    assert.ok(kick, `speed ${c.speed} must produce a kick event`);
    assert.equal(kick.speed, c.expect, `kick speed ${c.speed} must clamp to ${c.expect}`);
    const v = Math.hypot(pos.ball.vx, pos.ball.vy);
    assert.ok(
      Math.abs(v - c.expect) < 0.6,
      `ball speed after kick ${v.toFixed(2)}, expected ~${c.expect}`,
    );
  }
});

test('run rejected when the runner currently carries the ball', () => {
  const pos = createPossession(0, 0);
  assert.equal(pos.ball.owner, 'A');
  const events = stepPossession(pos, DT, { run: { runner: 'A', x: 30, y: 8 } });
  const rejected = events.find((e) => e.type === 'run-rejected');
  assert.ok(rejected, 'a run for the ball carrier must be rejected');
  assert.equal(rejected.reason, 'runner-carries-ball');
  assert.equal(pos.activeRun, null, 'no active run may start for the carrier');
  // The same command for an off-ball attacker is accepted.
  const events2 = stepPossession(pos, DT, { run: { runner: 'B', x: 12, y: 10 } });
  assert.ok(events2.some((e) => e.type === 'run-start' && e.runner === 'B'));
  assert.ok(pos.activeRun && pos.activeRun.runner === 'B');
});

// ---- P1.1 tackle ----
// A defender in sustained close-down of a MOVING carrier wins the ball;
// a set carrier shielding the ball is never tackled; a kick on the same
// tick escapes. D starts 3 units behind the carrier and chases it.

test('P1.1 tackle: a moving carrier is tackled after 0.20 s of close-down', () => {
  const pos = createPossession(0, 0);
  placePossession(pos, {
    pos: {
      A: { x: 30, y: 30 }, B: { x: 12, y: 24 }, C: { x: 48, y: 16 },
      D: { x: 30, y: 33 }, E: { x: 5, y: 5 }, K: { x: 55, y: 1 },
    },
    owner: 'A',
    mark: 'C',
  });
  // A carries straight down (toward y=0); D chases from 3 behind.
  // D is faster (8) than the carry (7), so D closes and sustains contact.
  let tackle = null;
  for (let i = 0; i < 600 && pos.phase === 'LIVE' && !tackle; i++) {
    const evs = stepPossession(pos, DT, { carry: { x: 30, y: 2 } });
    tackle = evs.find((e) => e.type === 'tackle') || null;
  }
  assert.ok(tackle, 'D must tackle the moving carrier');
  assert.equal(tackle.by, 'D');
  assert.equal(pos.ball.owner, 'D', 'the ball must transfer to the tackler');
  // The possession then ends by opponent control (0.40 s), not instantly.
  assert.equal(pos.phase, 'LIVE', 'a tackle alone must not end the possession');
});

test('P1.1 tackle: a set carrier shielding the ball is never tackled', () => {
  const pos = createPossession(0, 0);
  placePossession(pos, {
    pos: {
      A: { x: 30, y: 30 }, B: { x: 12, y: 24 }, C: { x: 48, y: 16 },
      D: { x: 30, y: 32.1 }, E: { x: 5, y: 5 }, K: { x: 55, y: 1 },
    },
    owner: 'A',
    mark: 'C',
  });
  // A stands still (no carry target). D is 2.1 away — inside the tackle
  // radius — and presses. No tackle may fire while A is stationary.
  const events = drive(pos, () => ({}), 300);
  assert.ok(!events.some((e) => e.type === 'tackle'), 'a stationary carrier must never be tackled');
  assert.equal(pos.ball.owner, 'A', 'A must keep the ball');
});

test('P1.1 tackle: a kick on the same tick escapes the tackle', () => {
  const pos = createPossession(0, 0);
  placePossession(pos, {
    pos: {
      A: { x: 30, y: 30 }, B: { x: 12, y: 24 }, C: { x: 48, y: 16 },
      D: { x: 30, y: 32.1 }, E: { x: 5, y: 5 }, K: { x: 55, y: 1 },
    },
    owner: 'A',
    mark: 'C',
  });
  // Let D close and sustain contact for 0.15 s (9 ticks, under the 0.20 s
  // window), then kick on the next tick: the kick must release the ball
  // and no tackle may fire on that tick.
  for (let i = 0; i < 9; i++) stepPossession(pos, DT, { carry: { x: 30, y: 2 } });
  const evs = stepPossession(pos, DT, { kick: { x: 12, y: 24, speed: 32 } });
  assert.ok(evs.some((e) => e.type === 'kick'), 'the kick must be issued');
  assert.ok(!evs.some((e) => e.type === 'tackle'), 'no tackle may fire on the kick tick');
  assert.equal(pos.ball.owner, 'NONE', 'the ball must be loose after the kick');
});

// ---- P1.1 Change 8: the ball carrier holds their ground ----
// A pressing defender must not herd a set carrier across the pitch.
// Grader evidence (pre-fix): on setup 1 D shoved B from (12,24) to
// (2.68,22.66) and glued to the ball, so every pass was intercepted at the
// carrier's feet and the headless demo scored 0/3.
test('P1.1 carrier holds ground: a pressing defender cannot herd a set carrier', () => {
  const pos = createPossession(1, 0);
  // A passes to B at once; B then stands still while D presses from (22,24).
  stepPossession(pos, DT, { kick: { x: 12, y: 24, speed: 32 } });
  const events = drive(pos, () => ({}), 240);
  assert.ok(events.some((e) => e.type === 'reception' && e.by === 'B'), 'B must receive');
  const b = pos.players.B;
  assert.ok(Math.abs(b.x - 12) < 0.01 && Math.abs(b.y - 24) < 0.01,
    `B must hold (12,24); actual (${b.x.toFixed(2)},${b.y.toFixed(2)})`);
  assert.equal(pos.ball.owner, 'B', 'B must keep the ball');
  const d = pos.players.D;
  const dd = Math.hypot(d.x - b.x, d.y - b.y);
  assert.ok(dd <= 2.5, `D must have pressed tight to B; actual distance ${dd.toFixed(2)}`);
  assert.ok(!events.some((e) => e.type === 'tackle'), 'a stationary carrier must never be tackled');
});
