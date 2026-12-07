// main.ts — entry point for THIRD MAN.
//
// Written with no TypeScript-only syntax (no annotations, no enums), so
// this one file loads in two places unchanged:
//   - Node 22.18+ / 24: `node main.ts` runs the headless deterministic demo
//     (the grader path). It plays a scripted run, writes a deterministic
//     action log + result to MAKEFUN_OUTPUT_DIR (default ./out), exits 0.
//   - Browser: index.html loads the compiled ./main.js (built from this
//     file with `npm run build`). GitHub Pages serves .ts as video/mp2t,
//     so the .ts itself cannot be loaded as a module script there.
//
// The match is driven ONLY through the run-level sim API
// (createRun / startPossession / stepRun / advanceRun / runSnapshot /
// lastPossessionFrames). No gameplay rules live here — only the scripted
// demo commands, which follow the T1 third-man shape from the amendment:
// A passes to B at speed 32, A runs deep to (30,8), B passes to C at
// tau = 3.25 s after the reception, C shoots at (35,0).
import { createRun, startPossession, stepRun, advanceRun, runSnapshot, lastPossessionFrames, TUNING, } from './src/sim.js';
import { createDemoScript } from './src/browser.js';
const DT = 1 / 60;
const VERSION = '1.1.0';
function isBrowser() {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}
// --- browser boot -----------------------------------------------------------
async function bootBrowser() {
    const { startBrowserGame } = await import('./src/browser.js');
    const canvas = document.getElementById('game');
    const hudRoot = document.getElementById('hud');
    if (!canvas || !hudRoot) {
        console.error('[third-man] missing #game canvas or #hud root');
        return;
    }
    startBrowserGame({ canvas, hudRoot, seed: 0 });
}
// --- headless deterministic demo --------------------------------------------
// Plays a full run with the scripted demo driver (one possession per
// setup, seeds fixed). The action log is the exact sequence of commands
// issued and sim events observed, in tick order — two runs produce
// identical output.
async function runHeadless() {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const outDir = process.env.MAKEFUN_OUTPUT_DIR || './out';
    await fs.mkdir(outDir, { recursive: true });
    const log = [];
    const run = createRun('run', 0);
    startPossession(run);
    const script = createDemoScript();
    let guard = 0;
    let lastEvents = [];
    while (runSnapshot(run).phase !== 'RESULT' && guard < 60000) {
        guard += 1;
        const snap = runSnapshot(run);
        if (snap.waiting) {
            // Capture replay frames before advancing (contract order).
            const frames = lastPossessionFrames(run) || [];
            log.push({
                tick: run.current ? run.current.tick : 0,
                kind: 'possession-end',
                possessionIndex: snap.possessionIndex,
                goals: snap.goals,
                frames: frames.length,
                result: snap.results[snap.results.length - 1] || null,
            });
            const advanced = advanceRun(run);
            const after = runSnapshot(run);
            if (after.phase === 'RESULT' || !advanced)
                break;
            if (!after.current)
                startPossession(run);
            script.reset();
            continue;
        }
        const pos = run.current;
        const cmd = script.commandFor(pos) || { kick: null, carry: null, run: null, cancelRun: false };
        const tick = pos ? pos.tick : 0;
        if (cmd.kick || cmd.run || cmd.cancelRun || cmd.carry) {
            log.push({ tick, kind: 'cmd', kick: cmd.kick || null, carry: cmd.carry || null, run: cmd.run || null, cancelRun: !!cmd.cancelRun });
        }
        const events = stepRun(run, DT, cmd);
        lastEvents = events;
        for (const e of events || []) {
            log.push({ tick, kind: 'event', type: e.type, time: e.time });
        }
    }
    const finalSnap = runSnapshot(run);
    const actionLog = {
        game: 'THIRD MAN',
        version: VERSION,
        mode: 'run',
        seed: 0,
        tuning: TUNING,
        log,
        result: {
            phase: finalSnap.phase,
            goals: finalSnap.goals,
            won: finalSnap.goals >= 2,
            perfect: finalSnap.goals === 3,
            results: finalSnap.results,
        },
    };
    await fs.writeFile(path.join(outDir, 'action-log.json'), `${JSON.stringify(actionLog, null, 2)}\n`, 'utf8');
    await fs.writeFile(path.join(outDir, 'game-result.json'), `${JSON.stringify(actionLog.result, null, 2)}\n`, 'utf8');
    console.log(`[third-man] headless run done: goals=${finalSnap.goals} won=${finalSnap.goals >= 2} events=${log.length} -> ${outDir}`);
    void lastEvents;
}
// --- entry --------------------------------------------------------------------
if (isBrowser()) {
    bootBrowser().catch((err) => console.error('[third-man] boot failed', err));
}
else {
    runHeadless().catch((err) => {
        console.error('[third-man] headless run failed', err);
        process.exit(1);
    });
}
export { bootBrowser, runHeadless, VERSION };
