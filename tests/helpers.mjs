// Shared helpers for the THIRD MAN sim test suite.
// Written fresh for this suite from the P1.0 prose spec; no code copied
// from planning documents. Only the public sim API is used.

import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TUNING,
  stepPossession,
  possessionSnapshot,
} from '../src/sim.js';

export const DT = TUNING.dt;
// Numeric event-time tolerance: +/-2 ticks (0.034 s), per the P1.0 annex.
export const TICK_TOL = 2 * DT;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function writeTrace(name, obj) {
  const dir = path.join(REPO_ROOT, 'evidence', 'traces');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

export function clonePos(pos) {
  return structuredClone(pos);
}

export function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

// Shortest distance from a point to a segment.
export function distPointSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// A single ball contact while the ball is loose: reception, interception,
// or a keeper save. A keeper catch is an 'interception' by K in this sim.
export function isBallContact(ev) {
  return ev.type === 'reception' || ev.type === 'interception' || ev.type === 'save';
}

export function isKeeperContact(ev) {
  return ev.type === 'save' || (ev.type === 'interception' && ev.by === 'K');
}

export function firstOf(events, pred) {
  for (const ev of events) if (pred(ev)) return ev;
  return null;
}

// Frame layout: [tick, Ax,Ay, Bx,By, Cx,Cy, Dx,Dy, Ex,Ey, Kx,Ky, ballX, ballY, owner]
export function frameAt(pos, tick) {
  return pos.frames.find((f) => f[0] === tick) || null;
}

// Lateral keeper-ball separation at the moment the ball crosses y = 1,
// linearly interpolated between the two frames straddling the crossing.
// Returns null when the ball never crosses y = 1 in the recorded frames.
export function separationAtY1(pos) {
  const fr = pos.frames;
  for (let i = 1; i < fr.length; i++) {
    const prev = fr[i - 1];
    const cur = fr[i];
    if (prev[14] > 1 && cur[14] <= 1) {
      const f = (prev[14] - 1) / (prev[14] - cur[14]);
      const ballX = prev[13] + f * (cur[13] - prev[13]);
      const kx = prev[11] + f * (cur[11] - prev[11]);
      return {
        separation: Math.abs(kx - ballX),
        ballX,
        keeperX: kx,
        tick: cur[0],
      };
    }
  }
  return null;
}

// Step driver that records every command issued and every event produced,
// so a fixture trace can be rebuilt from the driver alone.
export class Runner {
  constructor(pos) {
    this.pos = pos;
    this.commands = []; // { tick, time, cmd }
    this.events = []; // every event in order
  }

  snapshot() {
    return possessionSnapshot(this.pos);
  }

  // Issue cmd on the current tick; returns the events of that step.
  step(cmd) {
    const c = cmd || {};
    const tick = this.pos.tick;
    const time = this.pos.time;
    const evs = stepPossession(this.pos, DT, c);
    if (Object.keys(c).length > 0) {
      this.commands.push({ tick, time: +time.toFixed(4), cmd: JSON.parse(JSON.stringify(c)) });
    }
    this.events.push(...evs);
    return evs;
  }

  // Step with an empty command; returns the events of that step.
  idle() {
    return this.step({});
  }

  // Step until stopFn(runner, newEvents) returns true, or maxTicks elapse.
  // cmdFn(runner) supplies the command for each tick (default: empty).
  // Returns true when stopFn fired, false on hitting maxTicks.
  runUntil(stopFn, maxTicks, cmdFn) {
    for (let i = 0; i < maxTicks; i++) {
      if (this.pos.phase !== 'LIVE') return false;
      const cmd = cmdFn ? cmdFn(this) : {};
      const evs = this.step(cmd);
      if (stopFn(this, evs)) return true;
    }
    return false;
  }

  // Step until pos.time reaches target (absolute sim time).
  runUntilTime(target, maxTicks, cmdFn) {
    return this.runUntil((r) => r.pos.time >= target, maxTicks, cmdFn);
  }

  eventsOf(type) {
    return this.events.filter((e) => e.type === type);
  }
}

// A per-prediction check record: prediction text, actual value, pass/fail.
// The caller also asserts on pass so node:test reports the failure.
export function makeChecks() {
  const list = [];
  return {
    list,
    check(pass, id, prediction, actual) {
      list.push({ id, prediction, actual, pass: Boolean(pass) });
      return Boolean(pass);
    },
  };
}

export function fmt(n, digits = 3) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return String(n);
  return n.toFixed(digits);
}
