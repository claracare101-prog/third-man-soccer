// THIRD MAN — executable fixtures T1 / T2 / T3 (normative annex P1.0 +
// amendment P1.1, ROUND-66 Panggilan 3 §2 + BUILD-BRIEF-POST-OPEN §3).
//
// Predictions are implemented exactly as specified; a failed prediction is
// reported with actual vs predicted and the prediction is NOT loosened
// after seeing the result. Each fixture writes a trace JSON to
// evidence/traces/<name>.json with commands, events, key positions and a
// PASS/FAIL record per prediction.
//
// Timing base: tau = 0 at the reception event time of the opening pass.
// Tolerances: +/-2 ticks (0.034 s) except where a range is stated.
// P1.1 changes (see evidence/AMENDMENT-P1.1.md): T1 kick at tau 3.25
// (cover established); T3 switch pass at speed 32, reception window
// [0.50, 0.70]; T3 prefix restated to its LIVE-reachable form
// (D at its anchor (30,26), E on the ball->A cover segment (24,20));
// T3-central restated as a keeper-start coverage limit (the early shot
// scores against any keeper start in [24,36]).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPossession,
  placePossession,
  possessionSnapshot,
} from '../src/sim.js';
import {
  Runner,
  makeChecks,
  writeTrace,
  clonePos,
  dist,
  distPointSeg,
  isBallContact,
  isKeeperContact,
  separationAtY1,
  frameAt,
  fmt,
  TICK_TOL,
} from './helpers.mjs';

const SEED = 0;

// ---------------------------------------------------------------- T1 ----
const T1_START = {
  A: { x: 30, y: 34 }, B: { x: 12, y: 24 }, C: { x: 48, y: 16 },
  D: { x: 30, y: 26 }, E: { x: 30, y: 20 }, K: { x: 30, y: 1 },
};

// Opening pass A->B (speed 32), then the given command on the tick right
// after B's reception. Returns the runner, the reception event and tau0.
function t1Prefix(runCmd) {
  const pos = createPossession(0, SEED);
  const r = new Runner(pos);
  r.step({ kick: { x: 12, y: 24, speed: 32 } });
  let rec = null;
  r.runUntil((_rn, evs) => {
    rec = evs.find((e) => e.type === 'reception') || null;
    return rec !== null;
  }, 120);
  if (rec && runCmd) r.step(runCmd);
  return { r, rec, tau0: rec ? rec.time : null };
}

// Step until tau reaches target, then kick B->C at speed 32. Returns the
// kick event, the first ball contact after it, and E's distance to the
// B->C segment measured just before the kick.
function t1KickBC(r, tau0, targetTau) {
  let kicked = false;
  let kickEv = null;
  let eSegAtKick = null;
  let firstContact = null;
  for (let i = 0; i < 400 && r.pos.phase === 'LIVE'; i++) {
    const tau = r.pos.time - tau0;
    let cmd = {};
    if (!kicked && tau >= targetTau) {
      const s = r.snapshot();
      eSegAtKick = distPointSeg(s.players.E.x, s.players.E.y, 12, 24, 48, 16);
      cmd = { kick: { x: 48, y: 16, speed: 32 } };
      kicked = true;
    }
    const evs = r.step(cmd);
    for (const e of evs) {
      if (kicked && e.type === 'kick' && !kickEv) kickEv = e;
      if (kicked && !firstContact && isBallContact(e)) firstContact = e;
    }
    if (firstContact) break;
  }
  return { kickEv, firstContact, eSegAtKick };
}

test('T1 main: run A drags the cover and opens B->C', () => {
  const trace = {
    fixture: 'T1-main', seed: SEED, setup: 0, setupName: 'Give and Go',
    start: T1_START, mark: 'C',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t1Prefix({ run: { runner: 'A', x: 30, y: 8 } });
    trace.commands = r.commands;
    if (!rec) {
      checks.check(false, 'T1-P1', 'reception by B in [0.50, 0.75] s', 'no reception');
    } else {
      checks.check(
        rec.by === 'B' && rec.time >= 0.50 && rec.time <= 0.75,
        'T1-P1', 'reception by B in [0.50, 0.75] s', `by ${rec.by} at ${fmt(rec.time)} s`,
      );
      trace.keyPositions.reception = { tick: rec.tick, time: fmt(rec.time), by: rec.by };
      // Phase 2: watch the mark while A runs; kick B->C at tau = 3.25
      // (P1.1: E's cover is established by ~3.05; 3.00 catches it mid-transit).
      let markEv = null;
      let firstY14Tick = null;
      let kicked = false;
      let kickEv = null;
      let eSegAtKick = null;
      let firstContact = null;
      for (let i = 0; i < 400 && r.pos.phase === 'LIVE'; i++) {
        const tau = r.pos.time - tau0;
        let cmd = {};
        if (!kicked && tau >= 3.25) {
          const s = r.snapshot();
          eSegAtKick = distPointSeg(s.players.E.x, s.players.E.y, 12, 24, 48, 16);
          cmd = { kick: { x: 48, y: 16, speed: 32 } };
          kicked = true;
        }
        const evs = r.step(cmd);
        for (const e of evs) {
          if (e.type === 'mark-change' && !markEv) markEv = e;
          if (kicked && e.type === 'kick' && !kickEv) kickEv = e;
          if (kicked && !firstContact && isBallContact(e)) firstContact = e;
        }
        const s = r.snapshot();
        if (firstY14Tick === null && s.players.A.y <= 14) firstY14Tick = r.pos.tick;
        if (firstContact) break;
      }
      trace.commands = r.commands;
      trace.events = r.events;
      if (markEv) {
        const tauMark = markEv.time - tau0;
        const f = frameAt(r.pos, markEv.tick);
        const ayAtMark = f ? f[2] : null;
        trace.keyPositions.markChange = {
          tick: markEv.tick, tau: fmt(tauMark), from: markEv.from, to: markEv.to,
          aY: ayAtMark === null ? null : fmt(ayAtMark),
        };
        checks.check(
          markEv.from === 'C' && markEv.to === 'A' && tauMark >= 2.30 && tauMark <= 2.55,
          'T1-P2', 'mark C->A at tau in [2.30, 2.55]', `mark ${markEv.from}->${markEv.to} at tau ${fmt(tauMark)}`,
        );
        checks.check(
          firstY14Tick !== null && markEv.tick > firstY14Tick && ayAtMark !== null && ayAtMark <= 14,
          'T1-P3', 'mark change only after A reaches y<=14',
          `A first y<=14 at tick ${firstY14Tick}, mark-change at tick ${markEv.tick}, A y ${ayAtMark === null ? '?' : fmt(ayAtMark)}`,
        );
      } else {
        checks.check(false, 'T1-P2', 'mark C->A at tau in [2.30, 2.55]', 'no mark-change event');
        checks.check(false, 'T1-P3', 'mark change only after A reaches y<=14', 'no mark-change event');
      }
      if (eSegAtKick !== null) {
        trace.keyPositions.eDistanceToSegmentBC = fmt(eSegAtKick);
        checks.check(
          eSegAtKick > 2.0,
          'T1-P4', 'distance E to segment B-C > 2.00 before the kick', fmt(eSegAtKick),
        );
      } else {
        checks.check(false, 'T1-P4', 'distance E to segment B-C > 2.00 before the kick', 'kick never issued');
      }
      if (kickEv) {
        trace.keyPositions.kickBC = { tick: kickEv.tick, tau: fmt(kickEv.time - tau0), speed: kickEv.speed };
        checks.check(
          Math.abs(kickEv.time - tau0 - 3.25) <= TICK_TOL,
          'T1-HARNESS', 'kick B->C issued at tau 3.25 +/-2 ticks', `tau ${fmt(kickEv.time - tau0)}`,
        );
      }
      if (firstContact && kickEv) {
        const dtContact = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBC = {
          type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dtContact),
        };
        checks.check(
          firstContact.type === 'reception' && firstContact.by === 'C' && dtContact <= 1.25,
          'T1-P5', 'first contact of B->C is C within 1.25 s of release',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dtContact)} s after release`,
        );
      } else {
        checks.check(false, 'T1-P5', 'first contact of B->C is C within 1.25 s of release', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t1-main.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T1 return: B->A from the tau=3.25 state must be contested (or the risk-difference claim fails)', () => {
  const trace = {
    fixture: 'T1-return', seed: SEED, setup: 0,
    start: T1_START, mark: 'C',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t1Prefix({ run: { runner: 'A', x: 30, y: 8 } });
    if (!rec) {
      checks.check(false, 'T1-R0', 'prefix reception by B', 'no reception');
    } else {
      // Advance the main branch to tau = 3.25 without kicking.
      // (P1.1: the cover is established by ~3.05; 3.00 caught E mid-transit.)
      r.runUntil((rn) => rn.pos.time - tau0 >= 3.25, 400);
      const s = r.snapshot();
      trace.keyPositions.stateAtTau3 = {
        tau: fmt(r.pos.time - tau0),
        A: [fmt(s.players.A.x), fmt(s.players.A.y)],
        B: [fmt(s.players.B.x), fmt(s.players.B.y)],
        E: [fmt(s.players.E.x), fmt(s.players.E.y)],
        mark: s.mark,
      };
      // Branch from a clone of the exact tau=3.25 state.
      const clone = clonePos(r.pos);
      const r2 = new Runner(clone);
      const ax = s.players.A.x;
      const ay = s.players.A.y;
      let firstContact = null;
      let minSeg = Infinity;
      let prevBall = { x: clone.ball.x, y: clone.ball.y };
      let kickEv = null;
      for (let i = 0; i < 200 && r2.pos.phase === 'LIVE'; i++) {
        const cmd = i === 0 ? { kick: { x: ax, y: ay, speed: 32 } } : {};
        const evs = r2.step(cmd);
        const s2 = r2.snapshot();
        minSeg = Math.min(
          minSeg,
          distPointSeg(s2.players.E.x, s2.players.E.y, prevBall.x, prevBall.y, clone.ball.x, clone.ball.y),
        );
        prevBall = { x: clone.ball.x, y: clone.ball.y };
        for (const e of evs) {
          if (e.type === 'kick' && !kickEv) kickEv = e;
          if (!firstContact && isBallContact(e)) firstContact = e;
        }
        if (firstContact) break;
      }
      trace.commands = [...r.commands, ...r2.commands];
      trace.events = [...r.events, ...r2.events];
      const contested = firstContact
        && ((firstContact.type === 'interception' && firstContact.by === 'E') || minSeg <= 1.25);
      trace.keyPositions.returnPass = {
        firstContact: firstContact ? `${firstContact.type} by ${firstContact.by}` : 'none',
        dtAfterRelease: firstContact && kickEv ? fmt(firstContact.time - kickEv.time) : null,
        minSweptSeparationE: fmt(minSeg),
      };
      checks.check(
        Boolean(contested),
        'T1-P6',
        'return B->A: E contacts first, or E-ball swept separation <= 1.25 before A receives',
        firstContact
          ? `${firstContact.type} by ${firstContact.by}, min swept separation E ${fmt(minSeg)}`
          : `no contact, min swept separation E ${fmt(minSeg)}`,
      );
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t1-return.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T1 control 1: cancel run (A stays) — E keeps C, B->C is cut by E', () => {
  const trace = {
    fixture: 'T1-control1-cancel', seed: SEED, setup: 0,
    start: T1_START, mark: 'C', commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t1Prefix({ cancelRun: true });
    if (!rec) {
      checks.check(false, 'T1-C1a', 'prefix reception by B', 'no reception');
    } else {
      const { kickEv, firstContact } = t1KickBC(r, tau0, 3.0);
      trace.commands = r.commands;
      trace.events = r.events;
      const switched = r.events.some(
        (e) => e.type === 'mark-change' && e.to === 'A' && e.time - tau0 <= 3.0,
      );
      trace.keyPositions.markSwitchedToAByTau3 = switched;
      checks.check(!switched, 'T1-C1a', 'E does not switch mark to A up to tau 3.00', switched ? 'switched' : 'stays C');
      if (firstContact && kickEv) {
        const dt = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBC = { type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dt) };
        checks.check(
          firstContact.type === 'interception' && firstContact.by === 'E' && dt <= 0.80,
          'T1-C1b', 'first contact of B->C is E within 0.80 s of release',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dt)} s`,
        );
      } else {
        checks.check(false, 'T1-C1b', 'first contact of B->C is E within 0.80 s of release', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t1-control1.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T1 control 2: RUN A->(12,30) — E keeps C, B->C is cut by E', () => {
  const trace = {
    fixture: 'T1-control2-run-12-30', seed: SEED, setup: 0,
    start: T1_START, mark: 'C', commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t1Prefix({ run: { runner: 'A', x: 12, y: 30 } });
    if (!rec) {
      checks.check(false, 'T1-C2a', 'prefix reception by B', 'no reception');
    } else {
      const { kickEv, firstContact } = t1KickBC(r, tau0, 3.0);
      trace.commands = r.commands;
      trace.events = r.events;
      const switched = r.events.some(
        (e) => e.type === 'mark-change' && e.to === 'A' && e.time - tau0 <= 3.0,
      );
      trace.keyPositions.markSwitchedToAByTau3 = switched;
      checks.check(!switched, 'T1-C2a', 'E does not switch mark to A up to tau 3.00', switched ? 'switched' : 'stays C');
      if (firstContact && kickEv) {
        const dt = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBC = { type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dt) };
        checks.check(
          firstContact.type === 'interception' && firstContact.by === 'E' && dt <= 0.80,
          'T1-C2b', 'first contact of B->C is E within 0.80 s of release',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dt)} s`,
        );
      } else {
        checks.check(false, 'T1-C2b', 'first contact of B->C is E within 0.80 s of release', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t1-control2.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T1 probe: B->C at tau=0 (before any run) is cut by E', () => {
  const trace = {
    fixture: 'T1-probe-tau0', seed: SEED, setup: 0,
    start: T1_START, mark: 'C', commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t1Prefix(null);
    if (!rec) {
      checks.check(false, 'T1-PR', 'prefix reception by B', 'no reception');
    } else {
      // Kick on the very next tick after reception (tau ~= 0).
      const evs0 = r.step({ kick: { x: 48, y: 16, speed: 32 } });
      const kickEv = evs0.find((e) => e.type === 'kick');
      let firstContact = evs0.find(isBallContact) || null;
      for (let i = 0; i < 150 && !firstContact && r.pos.phase === 'LIVE'; i++) {
        const evs = r.idle();
        firstContact = evs.find(isBallContact) || null;
      }
      trace.commands = r.commands;
      trace.events = r.events;
      if (kickEv) {
        trace.keyPositions.kickBC = { tick: kickEv.tick, tau: fmt(kickEv.time - tau0) };
        checks.check(
          Math.abs(kickEv.time - tau0) <= TICK_TOL,
          'T1-HARNESS', 'probe kick issued at tau 0 +/-2 ticks', `tau ${fmt(kickEv.time - tau0)}`,
        );
      }
      if (firstContact && kickEv) {
        const dt = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBC = { type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dt) };
        checks.check(
          firstContact.type === 'interception' && firstContact.by === 'E' && dt <= 0.80,
          'T1-PR', 'first contact of B->C at tau=0 is E within 0.80 s of release',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dt)} s`,
        );
      } else {
        checks.check(false, 'T1-PR', 'first contact of B->C at tau=0 is E within 0.80 s of release', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t1-probe.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

// ---------------------------------------------------------------- T2 ----
const T2_START = {
  A: { x: 30, y: 34 }, B: { x: 12, y: 24 }, C: { x: 48, y: 10 },
  D: { x: 22, y: 24 }, E: { x: 44, y: 12 }, K: { x: 30, y: 1 },
};
const T2_ANCHOR_D = { x: 22, y: 24 };

function t2Prefix() {
  const pos = createPossession(1, SEED);
  const r = new Runner(pos);
  r.step({ kick: { x: 12, y: 24, speed: 32 } });
  let rec = null;
  r.runUntil((_rn, evs) => {
    rec = evs.find((e) => e.type === 'reception') || null;
    return rec !== null;
  }, 120);
  if (rec) r.step({ run: { runner: 'A', x: 30, y: 8 } });
  return { r, rec, tau0: rec ? rec.time : null };
}

test('T2 main: cover holds C, presser overcommits (D leaves anchor by tau 0.30)', () => {
  const trace = {
    fixture: 'T2-main', seed: SEED, setup: 1, setupName: 'Third Man',
    start: T2_START, mark: 'C',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t2Prefix();
    if (!rec) {
      checks.check(false, 'T2-P1', 'reception by B in [0.50, 0.75] s', 'no reception');
    } else {
      checks.check(
        rec.by === 'B' && rec.time >= 0.50 && rec.time <= 0.75,
        'T2-P1', 'reception by B in [0.50, 0.75] s', `by ${rec.by} at ${fmt(rec.time)} s`,
      );
      trace.keyPositions.reception = { tick: rec.tick, time: fmt(rec.time), by: rec.by };
      let dDispAt030 = null;
      let markAt250 = null;
      for (let i = 0; i < 400 && r.pos.phase === 'LIVE'; i++) {
        const tau = r.pos.time - tau0;
        if (dDispAt030 === null && tau >= 0.30) {
          const s = r.snapshot();
          dDispAt030 = dist(s.players.D.x, s.players.D.y, T2_ANCHOR_D.x, T2_ANCHOR_D.y);
          trace.keyPositions.dAtTau030 = {
            x: fmt(s.players.D.x), y: fmt(s.players.D.y), displacement: fmt(dDispAt030),
          };
        }
        if (tau >= 2.50) {
          markAt250 = r.snapshot().mark;
          break;
        }
        r.idle();
      }
      trace.commands = r.commands;
      trace.events = r.events;
      const switchedEarly = r.events.some(
        (e) => e.type === 'mark-change' && e.time - tau0 <= 2.50,
      );
      trace.keyPositions.markAtTau250 = markAt250;
      checks.check(
        !switchedEarly && markAt250 === 'C',
        'T2-P2', 'E still marks C up to tau 2.50',
        switchedEarly ? 'mark changed early' : `mark ${markAt250} at tau 2.50`,
      );
      if (dDispAt030 !== null) {
        checks.check(
          dDispAt030 >= 0.25,
          'T2-P3', 'D has moved >= 0.25 from anchor toward B by tau 0.30', fmt(dDispAt030),
        );
      } else {
        checks.check(false, 'T2-P3', 'D has moved >= 0.25 from anchor toward B by tau 0.30', 'tau 0.30 never reached');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t2-main.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T2 branch X: B->C at tau 0.30 is cut by D or E before C', () => {
  const trace = {
    fixture: 'T2-branch-X', seed: SEED, setup: 1,
    start: T2_START, mark: 'C', commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t2Prefix();
    if (!rec) {
      checks.check(false, 'T2-X', 'prefix reception by B', 'no reception');
    } else {
      r.runUntil((rn) => rn.pos.time - tau0 >= 0.30, 100);
      const evs0 = r.step({ kick: { x: 48, y: 10, speed: 32 } });
      const kickEv = evs0.find((e) => e.type === 'kick');
      let firstContact = evs0.find(isBallContact) || null;
      for (let i = 0; i < 200 && !firstContact && r.pos.phase === 'LIVE'; i++) {
        firstContact = r.idle().find(isBallContact) || null;
      }
      trace.commands = r.commands;
      trace.events = r.events;
      if (firstContact && kickEv) {
        const dt = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBC = { type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dt) };
        checks.check(
          firstContact.type === 'interception' && (firstContact.by === 'D' || firstContact.by === 'E') && dt <= 1.30,
          'T2-X', 'D or E touches the ball before C, within 1.30 s of release',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dt)} s`,
        );
      } else {
        checks.check(false, 'T2-X', 'D or E touches the ball before C, within 1.30 s of release', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t2-branch-x.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T2 branch Y: B->A return at tau 0.30 reaches A untouched, owner A holds', () => {
  const trace = {
    fixture: 'T2-branch-Y', seed: SEED, setup: 1,
    start: T2_START, mark: 'C', commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t2Prefix();
    if (!rec) {
      checks.check(false, 'T2-Y', 'prefix reception by B', 'no reception');
    } else {
      r.runUntil((rn) => rn.pos.time - tau0 >= 0.30, 100);
      const s = r.snapshot();
      const ax = s.players.A.x;
      const ay = s.players.A.y;
      // Kick toward A's position at release and stop A's run there.
      const evs0 = r.step({ kick: { x: ax, y: ay, speed: 32 }, cancelRun: true });
      const kickEv = evs0.find((e) => e.type === 'kick');
      let firstContact = evs0.find(isBallContact) || null;
      for (let i = 0; i < 200 && !firstContact && r.pos.phase === 'LIVE'; i++) {
        firstContact = r.idle().find(isBallContact) || null;
      }
      trace.commands = r.commands;
      trace.events = r.events;
      trace.keyPositions.kickTargetA = { x: fmt(ax), y: fmt(ay) };
      if (firstContact && kickEv) {
        const dt = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBA = { type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dt) };
        checks.check(
          firstContact.type === 'reception' && firstContact.by === 'A' && dt <= 0.80,
          'T2-Ya', 'A receives without D/E contact within 0.80 s of release',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dt)} s`,
        );
        if (firstContact.type === 'reception' && firstContact.by === 'A') {
          // Owner A must stay valid for >= 0.20 s after the reception.
          const tRec = firstContact.time;
          let held = true;
          let reached = false;
          for (let i = 0; i < 60 && r.pos.phase === 'LIVE'; i++) {
            r.idle();
            if (r.snapshot().ball.owner !== 'A') { held = false; break; }
            if (r.pos.time - tRec >= 0.20) { reached = true; break; }
          }
          const heldFor = fmt(Math.min(0.20, r.pos.time - tRec));
          trace.keyPositions.ownerAHeldSeconds = heldFor;
          checks.check(
            held && reached,
            'T2-Yb', 'owner A stays valid >= 0.20 s after reception', `held ${heldFor} s, kept=${held}`,
          );
        }
      } else {
        checks.check(false, 'T2-Ya', 'A receives without D/E contact within 0.80 s of release', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t2-branch-y.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T2 probe: B->C at tau 3.00 after the full run is still intercepted', () => {
  const trace = {
    fixture: 'T2-probe-tau3', seed: SEED, setup: 1,
    start: T2_START, mark: 'C', commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec, tau0 } = t2Prefix();
    if (!rec) {
      checks.check(false, 'T2-PR', 'prefix reception by B', 'no reception');
    } else {
      r.runUntil((rn) => rn.pos.time - tau0 >= 3.0, 400);
      const evs0 = r.step({ kick: { x: 48, y: 10, speed: 32 } });
      const kickEv = evs0.find((e) => e.type === 'kick');
      let firstContact = evs0.find(isBallContact) || null;
      for (let i = 0; i < 200 && !firstContact && r.pos.phase === 'LIVE'; i++) {
        firstContact = r.idle().find(isBallContact) || null;
      }
      trace.commands = r.commands;
      trace.events = r.events;
      if (firstContact && kickEv) {
        const dt = firstContact.time - kickEv.time;
        trace.keyPositions.firstContactBC = { type: firstContact.type, by: firstContact.by, dtAfterRelease: fmt(dt) };
        checks.check(
          firstContact.type === 'interception' && (firstContact.by === 'D' || firstContact.by === 'E'),
          'T2-PR', 'B->C at tau 3.00 is still intercepted by D or E',
          `${firstContact.type} by ${firstContact.by} at ${fmt(dt)} s after release`,
        );
      } else {
        checks.check(false, 'T2-PR', 'B->C at tau 3.00 is still intercepted by D or E', 'no contact observed');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t2-probe.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

// ---------------------------------------------------------------- T3 ----
// Prefix state, restated P1.1 to its LIVE-reachable form (see
// evidence/AMENDMENT-P1.1.md Change 7): D sits at its anchor (30,26) and E
// sits on the ball->A cover segment (24,20). A/B/C/K are unchanged. The
// timing audit is unaffected. The LIVE sequence that reaches this state
// (from setup 1): A->B pass; A runs to (30,8) so E switches mark C->A;
// C runs to (40,12); B carries to (20,16); A runs back to (30,28).
const T3_START = {
  A: { x: 30, y: 28 }, B: { x: 20, y: 16 }, C: { x: 40, y: 12 },
  D: { x: 30, y: 26 }, E: { x: 24, y: 20 }, K: { x: 24, y: 1 },
};

function t3Prefix(kx = 24) {
  const pos = createPossession(0, SEED);
  const start = { ...T3_START, K: { x: kx, y: 1 } };
  placePossession(pos, { pos: start, owner: 'B', mark: 'A' });
  const r = new Runner(pos);
  r.step({ kick: { x: 40, y: 12, speed: 32 } });
  let rec = null;
  r.runUntil((_rn, evs) => {
    rec = evs.find((e) => e.type === 'reception') || null;
    return rec !== null;
  }, 120);
  return { r, rec, start };
}

// Shoot from C after waiting `delay` seconds past the reception, on a clone
// of the post-reception state. Returns the branch runner and shot data.
function t3ShootFromReception(prefix, delay, aim) {
  const { r, rec } = prefix;
  const clone = clonePos(r.pos);
  const r2 = new Runner(clone);
  r2.runUntil((rn) => rn.pos.time - rec.time >= delay, 200);
  const evs0 = r2.step({ kick: { x: aim.x, y: aim.y, speed: 32 } });
  const kickEv = evs0.find((e) => e.type === 'kick');
  return { r2, rec, kickEv, kickStepEvents: evs0 };
}

test('T3 prefix: B->C switch at speed 32, reception window and keeper position', () => {
  const trace = {
    fixture: 'T3-prefix', seed: SEED,
    start: T3_START, mark: 'A',
    note: 'Prefix state is LIVE-reachable (see AMENDMENT-P1.1 Change 7); timing audit only.',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const { r, rec } = t3Prefix(24);
    trace.commands = r.commands;
    trace.events = r.events;
    if (!rec) {
      checks.check(false, 'T3-P1', 'reception by C in [0.50, 0.70] s', 'no reception');
    } else {
      checks.check(
        rec.by === 'C' && rec.time >= 0.50 && rec.time <= 0.70,
        'T3-P1', 'reception by C in [0.50, 0.70] s', `by ${rec.by} at ${fmt(rec.time)} s`,
      );
      const f = frameAt(r.pos, rec.tick);
      const kx = f ? f[11] : null;
      trace.keyPositions.reception = { tick: rec.tick, time: fmt(rec.time), by: rec.by, keeperX: kx === null ? null : fmt(kx) };
      checks.check(
        kx !== null && kx >= 24 && kx <= 29,
        'T3-P2', 'keeper x at reception in [24, 29]', kx === null ? 'no frame' : fmt(kx),
      );
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t3-prefix.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T3 early: C shoots (35,0) at reception+0.05 — GOAL, keeper beaten laterally', () => {
  const trace = {
    fixture: 'T3-early', seed: SEED,
    start: T3_START, mark: 'A',
    note: 'Prefix state is LIVE-reachable (see AMENDMENT-P1.1 Change 7); timing audit only.',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const prefix = t3Prefix(24);
    const { rec } = prefix;
    if (!rec) {
      checks.check(false, 'T3-E1', 'prefix reception by C', 'no reception');
    } else {
      const { r2, kickEv, kickStepEvents } = t3ShootFromReception(prefix, 0.05, { x: 35, y: 0 });
      let goalEv = kickStepEvents.find((e) => e.type === 'goal') || null;
      let keeperEv = kickStepEvents.find(isKeeperContact) || null;
      for (let i = 0; i < 120 && !goalEv && r2.pos.phase === 'LIVE'; i++) {
        const evs = r2.idle();
        goalEv = evs.find((e) => e.type === 'goal') || goalEv;
        keeperEv = evs.find(isKeeperContact) || keeperEv;
      }
      trace.commands = [...prefix.r.commands, ...r2.commands];
      trace.events = [...prefix.r.events, ...r2.events];
      if (kickEv) {
        trace.keyPositions.shot = { tick: kickEv.tick, time: fmt(kickEv.time), delayAfterReception: fmt(kickEv.time - rec.time) };
        checks.check(
          Math.abs(kickEv.time - rec.time - 0.05) <= TICK_TOL,
          'T3-HARNESS', 'early shot released at reception+0.05 +/-2 ticks',
          `delay ${fmt(kickEv.time - rec.time)} s`,
        );
      }
      if (goalEv && kickEv) {
        const dt = goalEv.time - kickEv.time;
        trace.keyPositions.goal = { goalX: goalEv.goalX, dtAfterRelease: fmt(dt) };
        checks.check(dt <= 0.50, 'T3-E1', 'ball crosses the goal-plane between the posts within 0.50 s of release', `goal at ${fmt(dt)} s, x=${goalEv.goalX}`);
      } else {
        checks.check(false, 'T3-E1', 'ball crosses the goal-plane between the posts within 0.50 s of release', goalEv ? 'goal without release time' : 'no goal');
      }
      const sep = separationAtY1(r2.pos);
      trace.keyPositions.separationAtY1 = sep ? { separation: fmt(sep.separation), ballX: fmt(sep.ballX), keeperX: fmt(sep.keeperX) } : null;
      checks.check(
        sep !== null && sep.separation > 1.25,
        'T3-E2', 'lateral keeper-ball separation > 1.25 as the ball crosses y=1',
        sep ? fmt(sep.separation) : 'ball never crossed y=1',
      );
      checks.check(!keeperEv, 'T3-E3', 'no keeper contact before the goal-plane', keeperEv ? `${keeperEv.type} by ${keeperEv.by}` : 'none');
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t3-early.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T3 late: C shoots (35,0) at reception+0.85 — keeper recovers and contacts first, no goal', () => {
  const trace = {
    fixture: 'T3-late', seed: SEED,
    start: T3_START, mark: 'A',
    note: 'Prefix state is LIVE-reachable (see AMENDMENT-P1.1 Change 7); timing audit only.',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const prefix = t3Prefix(24);
    const { rec } = prefix;
    if (!rec) {
      checks.check(false, 'T3-L1', 'prefix reception by C', 'no reception');
    } else {
      const { r2, kickEv, kickStepEvents } = t3ShootFromReception(prefix, 0.85, { x: 35, y: 0 });
      let goalEv = kickStepEvents.find((e) => e.type === 'goal') || null;
      let keeperEv = kickStepEvents.find(isKeeperContact) || null;
      const releaseTime = kickEv ? kickEv.time : null;
      // Watch until the possession ends or 2.0 s after the release.
      for (let i = 0; i < 240 && r2.pos.phase === 'LIVE'; i++) {
        if (releaseTime !== null && r2.pos.time - releaseTime > 2.0) break;
        const evs = r2.idle();
        goalEv = evs.find((e) => e.type === 'goal') || goalEv;
        keeperEv = evs.find(isKeeperContact) || keeperEv;
      }
      trace.commands = [...prefix.r.commands, ...r2.commands];
      trace.events = [...prefix.r.events, ...r2.events];
      trace.keyPositions.endState = { phase: r2.pos.phase, endReason: r2.pos.endReason, scored: r2.pos.scored };
      if (keeperEv && releaseTime !== null) {
        const dt = keeperEv.time - releaseTime;
        trace.keyPositions.keeperContact = { type: keeperEv.type, by: keeperEv.by, dtAfterRelease: fmt(dt) };
        checks.check(
          dt <= 0.50,
          'T3-L1', 'keeper contacts the ball before the goal-plane within 0.50 s of release',
          `${keeperEv.type} by ${keeperEv.by} at ${fmt(dt)} s`,
        );
      } else {
        checks.check(false, 'T3-L1', 'keeper contacts the ball before the goal-plane within 0.50 s of release', 'no keeper contact');
      }
      checks.check(!goalEv, 'T3-L2', 'no goal on the late shot', goalEv ? `goal at ${fmt(goalEv.time - releaseTime)} s` : 'none');
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t3-late.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T3 direct B: shot B->(24,0) at t=0.05 is stopped by the keeper, no goal', () => {
  const trace = {
    fixture: 'T3-direct-b', seed: SEED,
    start: T3_START, mark: 'A',
    note: 'Prefix state is LIVE-reachable (see AMENDMENT-P1.1 Change 7); timing audit only.',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const pos = createPossession(0, SEED);
    placePossession(pos, { pos: T3_START, owner: 'B', mark: 'A' });
    const r = new Runner(pos);
    r.runUntil((rn) => rn.pos.time >= 0.05, 60);
    const evs0 = r.step({ kick: { x: 24, y: 0, speed: 32 } });
    const kickEv = evs0.find((e) => e.type === 'kick');
    let goalEv = evs0.find((e) => e.type === 'goal') || null;
    let keeperEv = evs0.find(isKeeperContact) || null;
    const releaseTime = kickEv ? kickEv.time : null;
    for (let i = 0; i < 240 && r.pos.phase === 'LIVE'; i++) {
      if (releaseTime !== null && r.pos.time - releaseTime > 2.0) break;
      const evs = r.idle();
      goalEv = evs.find((e) => e.type === 'goal') || goalEv;
      keeperEv = evs.find(isKeeperContact) || keeperEv;
    }
    trace.commands = r.commands;
    trace.events = r.events;
    trace.keyPositions.endState = { phase: r.pos.phase, endReason: r.pos.endReason, scored: r.pos.scored };
    if (keeperEv && releaseTime !== null) {
      const dt = keeperEv.time - releaseTime;
      trace.keyPositions.keeperContact = { type: keeperEv.type, by: keeperEv.by, dtAfterRelease: fmt(dt) };
      checks.check(
        dt <= 0.60,
        'T3-D1', 'keeper contacts the ball before the goal-plane within 0.60 s of release',
        `${keeperEv.type} by ${keeperEv.by} at ${fmt(dt)} s`,
      );
    } else {
      checks.check(false, 'T3-D1', 'keeper contacts the ball before the goal-plane within 0.60 s of release', 'no keeper contact');
    }
    checks.check(!goalEv, 'T3-D2', 'no goal on the direct B shot', goalEv ? `goal at ${fmt(goalEv.time - releaseTime)} s` : 'none');
  } finally {
    trace.checks = checks.list;
    writeTrace('t3-direct-b.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T3 central keeper: K starts at (32,1) — early shot still scores (keeper-start coverage limit)', () => {
  const trace = {
    fixture: 'T3-central', seed: SEED,
    start: { ...T3_START, K: { x: 32, y: 1 } }, mark: 'A',
    note: 'Restated P1.1 (AMENDMENT-P1.1 Change 6): the early (35,0) shot scores against ANY keeper start in [24,36] — the switch pass drags K to ~28 and leaves it moving left, and the 0.367 s flight is too short to cover the remaining ~7 units. Proven by sweeping K starts 24/30/32/33/34/35/36 (all concede) and by direct shots (also concede). The keeper saves the same shot only with time (T3-late) or aimed at it (T3-direct-B).',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const prefix = t3Prefix(32);
    const { rec } = prefix;
    if (!rec) {
      checks.check(false, 'T3-C1', 'prefix reception by C', 'no reception');
    } else {
      const f = frameAt(prefix.r.pos, rec.tick);
      trace.keyPositions.reception = { tick: rec.tick, time: fmt(rec.time), keeperX: f ? fmt(f[11]) : null };
      const { r2, kickEv, kickStepEvents } = t3ShootFromReception(prefix, 0.05, { x: 35, y: 0 });
      let goalEv = kickStepEvents.find((e) => e.type === 'goal') || null;
      let keeperEv = kickStepEvents.find(isKeeperContact) || null;
      const releaseTime = kickEv ? kickEv.time : null;
      for (let i = 0; i < 120 && !goalEv && r2.pos.phase === 'LIVE'; i++) {
        const evs = r2.idle();
        goalEv = evs.find((e) => e.type === 'goal') || goalEv;
        keeperEv = evs.find(isKeeperContact) || keeperEv;
      }
      trace.commands = [...prefix.r.commands, ...r2.commands];
      trace.events = [...prefix.r.events, ...r2.events];
      trace.keyPositions.endState = { phase: r2.pos.phase, endReason: r2.pos.endReason, scored: r2.pos.scored };
      if (keeperEv && releaseTime !== null) {
        const dt = keeperEv.time - releaseTime;
        trace.keyPositions.keeperContact = { type: keeperEv.type, by: keeperEv.by, dtAfterRelease: fmt(dt) };
      }
      checks.check(!keeperEv, 'T3-C1', 'no keeper contact before the goal-plane on the central-keeper early shot', keeperEv ? `${keeperEv.type} by ${keeperEv.by}` : 'none');
      if (goalEv && releaseTime !== null) {
        const dt = goalEv.time - releaseTime;
        trace.keyPositions.goal = { goalX: goalEv.goalX, dtAfterRelease: fmt(dt) };
        checks.check(dt <= 0.50, 'T3-C2', 'early shot crosses the goal-plane between the posts within 0.50 s of release', `goal at ${fmt(dt)} s, x=${goalEv.goalX}`);
      } else {
        checks.check(false, 'T3-C2', 'early shot crosses the goal-plane between the posts within 0.50 s of release', 'no goal');
      }
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t3-central.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});

test('T3 negative control: C aims (39,0) early — must MISS (outside the mouth)', () => {
  const trace = {
    fixture: 'T3-negative', seed: SEED,
    start: T3_START, mark: 'A',
    note: 'Prefix state is LIVE-reachable (see AMENDMENT-P1.1 Change 7); timing audit only.',
    commands: [], events: [], keyPositions: {}, checks: [],
  };
  const checks = makeChecks();
  try {
    const prefix = t3Prefix(24);
    const { rec } = prefix;
    if (!rec) {
      checks.check(false, 'T3-N1', 'prefix reception by C', 'no reception');
    } else {
      const { r2, kickEv, kickStepEvents } = t3ShootFromReception(prefix, 0.05, { x: 39, y: 0 });
      let goalEv = kickStepEvents.find((e) => e.type === 'goal') || null;
      for (let i = 0; i < 240 && !goalEv && r2.pos.phase === 'LIVE'; i++) {
        goalEv = r2.idle().find((e) => e.type === 'goal') || goalEv;
      }
      trace.commands = [...prefix.r.commands, ...r2.commands];
      trace.events = [...prefix.r.events, ...r2.events];
      trace.keyPositions.endState = { phase: r2.pos.phase, endReason: r2.pos.endReason, scored: r2.pos.scored };
      checks.check(!goalEv, 'T3-N1', 'aim (39,0) is a MISS, not a goal', goalEv ? `goal at x=${goalEv.goalX}` : 'no goal');
      checks.check(
        r2.pos.endReason === 'out',
        'T3-N2', 'possession ends as out (goal-line)', `endReason ${r2.pos.endReason}`,
      );
    }
  } finally {
    trace.checks = checks.list;
    writeTrace('t3-negative.json', trace);
  }
  for (const c of checks.list) {
    assert.ok(c.pass, `${c.id}: predicted ${c.prediction}; actual ${c.actual}`);
  }
});
