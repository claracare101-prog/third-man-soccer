# THIRD MAN — Move the runner. Open the pass.

![THIRD MAN](https://img.shields.io/badge/game-THIRD%20MAN-coral)
![Node](https://img.shields.io/badge/node-%3E%3D22-blue)
![License](https://img.shields.io/badge/license-MIT-green)

An arcade soccer attacking challenge for the make.fun bounty
`best-soccer-game-20261207-1600`. Three attackers (A/B/C) against two
defenders (D/E) and a keeper (K) on a half-pitch. You control the ball
carrier **and** command one off-ball run at the same time — the run drags
the cover defender and opens the passing lane. That is the whole game:
**move the runner, open the pass.**

- **3 attacks. Score twice to win. No offside.**
- One run = three 25-second possessions. 0–1 goals = loss, 2 = win,
  3 = perfect run.
- Practice mode (no score), retry, restart with confirmation, and a
  read-only replay of your last real possession.
- No dependencies, no network, no accounts. All assets are code-native.

## Play

Open `index.html` in a desktop or mobile browser — no server needed.
No build step; the game is plain ES modules plus one TypeScript
entrypoint for the headless grader (see below).

### The idea in 15 seconds

1. A passes to B.
2. While the ball travels, command A to run past the defender.
3. The cover follows A — so B can play C into the space, or return the
   ball to A. Direct shots and carries also count: every legal goal
   counts, and every pass can be intercepted.

### Pointer / touch (one finger)

- **Tap a teammate** (A/B/C without the ball) to select them as the runner.
- **Tap empty space** to move the carrier (BALL mode) or to send the
  selected runner there (RUN mode).
- **Drag from the ball** and release to pass/shoot — longer drag = more
  power. Releasing over the HUD, or if the owner changes mid-drag,
  cancels the kick.
- **BALL** cancels an unconfirmed run selection (never an active run).
- **CANCEL** stops the active run. **FOCUS** slows the whole game to
  0.20× for up to 3 real seconds per possession. **SLOW** (before a run)
  plays everything at 0.65× for accessibility.
- If a tap is ambiguous (markers overlap), a chooser asks explicitly —
  the game never guesses.

### Keyboard (canvas focused, LIVE)

| Key | Action |
|---|---|
| R | Cycle runner A → B → C |
| Arrow keys | Move RUN preview / move carrier (BALL mode) / adjust aim (while charging) |
| Enter | Confirm RUN |
| B | Back to BALL mode |
| WASD / arrows | Move the carrier (BALL mode only) |
| Space (hold, release) | Charge kick, release to kick |
| F | Focus (0.20×, 3 s real-time budget per possession) |
| P | Pause |
| Esc | Cancel run/aim, then pause |

Tab / Shift-Tab only move DOM focus, as usual.

## Headless grader

`main.ts` is the Node entrypoint (node ≥ 22). It runs a deterministic
three-possession scripted demo and writes a deterministic action log
plus a build result to `MAKEFUN_OUTPUT_DIR` (default `./out`), then
exits 0 in well under 10 seconds:

```sh
node main.ts
MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

Two runs produce byte-identical `action-log.json` files (no wall clock,
no unseeded randomness, fixed 1/60 s step).

## Layout

```text
main.ts            Node entrypoint (headless demo; browser boots from src/browser.js)
index.html         Browser shell
src/sim.js         Pure simulation: physics, D/E/K AI, possessions, runs, replay frames
src/render.js      Canvas 2D rendering (60×48 logical pitch, DPR-aware)
src/input.js       Input state machine (pointer/touch/keyboard, P2 grammar)
src/hud.js         HUD + screens (READY / NEXT / RESULT / PAUSED / REPLAY)
src/browser.js     Browser bootstrap: rAF fixed-step loop, focus budget, persistence
src/style.css      Ink/navy + liquid-glass HUD, system font, reduced-motion support
tests/             Node tests: sim unit tests, T1/T2/T3 fixtures, dominance audit
```

## Rules (short)

- Field 60×48, attack toward y = 0, goal mouth x 23–37. No offside.
- Possession ends on a goal, the ball going out, a defender/keeper
  holding the ball for 0.4 s, or the 25 s clock running out. A
  momentary deflection is not possession.
- Defenders react to what they have already seen: D presses inside
  10 units (0.15 s reaction), E covers the most threatening off-ball
  attacker with hysteresis, the keeper reads the ball 0.15 s late and
  can only save what it physically touches. No hidden catch radius,
  no homing, no scripted goals.
- FOCUS is a time-scale override (0.20×), not a freeze; its 3 s budget
  is real time and does not refill on toggle.

## Status

Vertical slice complete: final first frame, BALL/RUN input, wall-pass
and interception, three authored setups, run payoff, replay, pause /
hidden / resize handling, headless determinism verified (2 identical
runs, < 1 s each).

Known open items (see `evidence/` in the working directory, not part
of the entry): two P1.0 fixture predictions failed in the sim as built
(T1 return-pass risk difference; T3 central-keeper comparison), and a
partial-dominance signal (straight carry on setups 2–3, camping on
setup 2). Per the frozen-tuning rule these need an amendment + full
re-run of controls, not a patch. Browser playtest evidence and
independent-player evidence are still missing.

## License

MIT — see `LICENSE`.
