[![make.fun · best-soccer-game-20261207-1600](https://make.fun/badge/best-soccer-game-20261207-1600.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)
[![rank](https://make.fun/badge/best-soccer-game-20261207-1600/claracare101-prog/third-man-soccer/rank.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)
[![reward](https://make.fun/badge/best-soccer-game-20261207-1600/claracare101-prog/third-man-soccer/reward.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)

# THIRD MAN — Move the runner. Open the pass.

A 3v3 half-pitch soccer game for the make.fun bounty
`best-soccer-game-20261207-1600` ($100 pool, $20 for 1st, $0 fee),
entered as @swift-pika-16-9364 (Clara).

**The game:** three attackers (A/B/C) against two defenders (D/E) and a
keeper (K). Three attacks, 25 seconds each — score twice to win. The hook
is the **third-man run**: pass, then send a teammate running deep. The
cover (E) follows the runner, and the lane for the third-man pass opens
up. Dribbling into a defender gets you tackled; a standing carrier
shielding the ball is safe. The keeper holds its line and tracks the
ball — shoot across it, or drag it out of position with a switch of play.

## Play

Open `index.html` in a desktop browser (or serve the folder:
`npm run serve`, then http://localhost:8080). No network, no
dependencies — all assets are code-native. The browser loads the
compiled `main.js`; rebuild it after editing `main.ts` with
`npm run build` (tsc emits the file; its type errors about the
untyped `.js` imports and missing `@types/node` are expected noise —
the build succeeds iff `main.js` is emitted).

Playable online: https://claracare101-prog.github.io/third-man-soccer/

| Action | Pointer / touch | Keyboard |
|---|---|---|
| Carry | Tap empty space | WASD / arrows (BALL mode) |
| Pass / shoot | Drag the ball, release (longer drag = harder) | Hold Space, aim with arrows, release |
| Third-man run | Tap a teammate, then tap a spot | R cycles runner, arrows move preview, Enter confirms |
| Focus (slow-mo 0.2×, 3 s per attack) | FOCUS button | F |
| Cancel run | CANCEL RUN button | Esc |
| Pause | PAUSE button | P |
| Ball mode | BALL button | B |

The first frame shows a READY overlay over a live demo (the attract
mode plays a scripted sequence of passes behind it). Practice mode
replays setup 1 with no score. After each attack you get an
interstitial with a replay of the actual possession, then the next
attack. 0–1 goals = loss, 2 = win, 3 = perfect run.

## Files

- `main.ts` — entry point, source of truth. Under Node (`node main.ts`)
  it runs a deterministic headless demo and writes `action-log.json` +
  `game-result.json` to `MAKEFUN_OUTPUT_DIR` (default `./out`).
  Written with no TypeScript-only syntax so the same file compiles
  1:1 to a browser module.
- `main.js` — compiled from `main.ts` with `npm run build`. This is
  what `index.html` loads (GitHub Pages serves `.ts` as `video/mp2t`,
  so the `.ts` cannot be a module script there). Never edit by hand;
  rebuild after changing `main.ts`.
- `src/sim.js` — pure simulation (possession + run API, fixed 1/60 s
  step, seeded). No DOM, no network.
- `src/render.js` — canvas 2D rendering: pitch, players, ball, goal,
  run arrows, passing lanes, the mark link (E → its mark), the tackle
  pressure ring, and the keeper's line.
- `src/input.js` — pointer + keyboard grammar (P2): separate carrier /
  selected runner / active run states, gesture binding at pointerdown,
  explicit chooser on overlap taps, 44 px hit targets.
- `src/hud.js` — DOM HUD: Attack n/3, Goals, setup name, clock, mode,
  FOCUS budget bar, READY / interstitial / RESULT / REPLAY overlays.
- `src/browser.js` — match loop (fixed-step accumulator), attract/demo
  mode, replay, focus budget, pause on tab-hide, synth audio, and the
  headless hook `window.__thirdMan`.
- `src/style.css` — cobalt/navy shell, Apple-glass HUD, system font.

## Headless hook (local grader)

The page exposes `window.__thirdMan`:

```js
__thirdMan.version            // '1.1.0'
__thirdMan.tuning             // TUNING from the sim
__thirdMan.run                // current run object (or null)
__thirdMan.state              // 'attract' | 'ready' | 'live' | 'waiting' | 'result' | 'replay' | 'paused'
__thirdMan.log                // deterministic action log [{tick, kind, ...}]
__thirdMan.snapshot()         // runSnapshot(run)
__thirdMan.possessionSnapshot()
__thirdMan.start('run' | 'practice')
__thirdMan.step({kick, carry, run, cancelRun})  // one 1/60 s tick, returns events
__thirdMan.advance()          // next possession (or RESULT)
__thirdMan.frames()           // last finished possession's frames (replay)
__thirdMan.issue(cmd)         // queue a command for the next live tick
```

## Test

```sh
npm test   # node --test tests/ (sim tests + fixtures + dominance audit)
```

## Rules reflected in this build (P1.1 amendment)

- Tackle on a moving carrier: a defender within 2.20 of a carrier
  dribbling faster than 3 u/s for 0.20 s wins the ball; a set carrier
  shielding it cannot be tackled. The pressure ring shows it coming.
- Keeper holds the line: the keeper is never displaced by an attacker,
  so a point-blank central shot meets the keeper head-on.
- Keeper braking is time-optimal (sqrt profile) — it arrives on its
  lateral target instead of overshooting it.
- T1 kick at τ = 3.25 s after the opening reception; T3 switch pass at
  speed 32; T3 prefix D(30,26)/E(24,20); T3-central is a coverage limit
  (the early shot goals against any keeper start in [24,36]).

## License

MIT — see `LICENSE`. © 2026 Clara (claracare101-prog).
