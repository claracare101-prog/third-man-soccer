// THIRD MAN — entrypoint (node22, TypeScript, erasable syntax only).
//
// Headless (grader): runs a deterministic three-possession demo with a
// fixed scripted input timeline, writes a deterministic action log plus a
// build result to MAKEFUN_OUTPUT_DIR (default ./out), exits 0 < 10 s.
// Writes nothing outside the output directory and reads no files.
//
// Browser: this file is not loaded by index.html (browsers cannot run TS);
// the browser game boots from src/browser.js instead.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { TUNING, createRun, stepRun, advanceRun, runSnapshot } from './src/sim.js';

type ScriptedAction = {
  at: number;
  kind: 'kick' | 'run' | 'carry' | 'cancelRun';
  x?: number;
  y?: number;
  speed?: number;
  runner?: 'A' | 'B' | 'C';
};

// Fixed demo script per possession (sim seconds, relative to possession start).
// Possession 1 (Give and Go): A->B, run A down the middle, B->C, C shoots near post.
const DEMO_SCRIPT: ScriptedAction[][] = [
  [
    { at: 0, kind: 'kick', x: 12, y: 24, speed: 32 },
    { at: 0.6, kind: 'run', runner: 'A', x: 30, y: 8 },
    { at: 3.0, kind: 'kick', x: 48, y: 16, speed: 32 },
    { at: 4.15, kind: 'kick', x: 24, y: 0, speed: 32 },
  ],
  // Possession 2 (Third Man): A->B, run A, quick return B->A, A shoots far post.
  [
    { at: 0, kind: 'kick', x: 12, y: 24, speed: 32 },
    { at: 0.6, kind: 'run', runner: 'A', x: 30, y: 8 },
    { at: 0.87, kind: 'kick', x: 30, y: 32.6, speed: 32 },
    { at: 0.87, kind: 'cancelRun' },
    { at: 1.5, kind: 'carry', x: 30, y: 20 },
    { at: 3.35, kind: 'kick', x: 24, y: 0, speed: 48 },
  ],
  // Possession 3 (Switch): A->B, carry B away from the presser, run A drags
  // the cover, B->C, C shoots near post.
  [
    { at: 0, kind: 'kick', x: 14, y: 20, speed: 32 },
    { at: 0.7, kind: 'carry', x: 10, y: 14 },
    { at: 0.7, kind: 'run', runner: 'A', x: 30, y: 8 },
    { at: 3.6, kind: 'kick', x: 46, y: 14, speed: 32 },
    { at: 4.72, kind: 'kick', x: 24, y: 0, speed: 48 },
  ],
];

function runDemo(): Record<string, unknown> {
  const run = createRun('run', 0);
  const log: Record<string, unknown>[] = [];
  const dt = TUNING.dt;
  let guard = 0;
  while (run.phase !== 'RESULT' && guard < 60 * 60 * 3) {
    guard += 1;
    const snap = runSnapshot(run);
    const idx = Math.min(snap.possessionIndex, DEMO_SCRIPT.length - 1);
    const script = DEMO_SCRIPT[idx];
    const t = snap.current ? snap.current.time : 0;
    const cmd: Record<string, unknown> = {};
    for (const a of script) {
      if (Math.abs(a.at - t) < dt / 2) {
        if (a.kind === 'kick') cmd.kick = { x: a.x, y: a.y, speed: a.speed };
        else if (a.kind === 'run') cmd.run = { runner: a.runner, x: a.x, y: a.y };
        else if (a.kind === 'carry') cmd.carry = { x: a.x, y: a.y };
        else if (a.kind === 'cancelRun') cmd.cancelRun = true;
      }
    }
    const events = stepRun(run, dt, cmd);
    for (const e of events) {
      log.push({
        possession: run.possessionIndex,
        tick: e.tick,
        time: Number(e.time.toFixed(4)),
        type: e.type,
        ...(e.by !== undefined ? { by: e.by } : {}),
        ...(e.reason !== undefined ? { reason: e.reason } : {}),
        ...(e.from !== undefined ? { from: e.from, to: e.to } : {}),
      });
    }
    if (run.waiting) {
      log.push({
        possession: run.possessionIndex,
        type: 'possession-summary',
        goals: run.goals,
        results: run.results.map((r) => ({ setup: r.setupName, scored: r.scored, reason: r.reason })),
      });
      advanceRun(run);
    }
  }
  const finalSnap = runSnapshot(run);
  return {
    game: 'THIRD MAN',
    subtitle: 'Move the runner. Open the pass.',
    mode: 'run',
    seed: 0,
    goals: finalSnap.goals,
    results: finalSnap.results,
    won: finalSnap.goals >= 2,
    perfect: finalSnap.goals === 3,
    actionLog: log,
  };
}

function main(): void {
  // Browser guard: this entrypoint is headless-only.
  if (typeof document !== 'undefined') return;
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || './out';
  const result = runDemo();
  fs.mkdirSync(outDir, { recursive: true });
  const logPath = path.join(outDir, 'action-log.json');
  const resultPath = path.join(outDir, 'build-result.json');
  fs.writeFileSync(logPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  fs.writeFileSync(
    resultPath,
    JSON.stringify(
      {
        game: result.game,
        mode: result.mode,
        goals: result.goals,
        won: result.won,
        perfect: result.perfect,
        results: result.results,
        actionLogEntries: (result.actionLog as unknown[]).length,
        deterministic: true,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
}

main();
