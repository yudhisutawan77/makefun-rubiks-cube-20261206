# Rubik's Cube Solver — make.fun

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yudhisutawan77/makefun-rubiks-cube-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yudhisutawan77/makefun-rubiks-cube-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube 3x3x3 solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
`rubiks-cube-solver-01-run-20261206` (pot $150, top 50 paid).

## What it is

`main.ts` is a from-scratch implementation of Herbert Kociemba's two-phase algorithm in
pure TypeScript (stdlib only, no dependencies, no network):

- **Phase 1** drives the cube into the subgroup G1 = ⟨U, D, R2, F2, L2, B2⟩ with an
  IDA\* search guided by pruning tables over the twist / flip / slice coordinates.
- **Phase 2** finishes the cube inside G1 with a second IDA\* search over the corner /
  edge permutation coordinates.
- All move and pruning tables are built at run time from the cubie model, so the
  repository ships no lookup tables and stays far under the 1 MiB cap.
- Unlike a first-solution-only two-phase solver, it keeps every solution it finds and
  returns the shortest one within a fixed per-cube **node budget** (25,000,000 nodes),
  stopping early at 18 moves. The search counts nodes, never the wall clock, so two
  executions on the same set write byte-identical answers.

## Results (practice set, 10 cubes)

| | this solver | house baseline (two-phase 1.0.0) |
|---|---|---|
| mean solution length | **19.7** | 21.7 |
| mean points per cube | **667** | 585 |
| score | **667,388** | 585,405 |
| wall time (10 cubes) | ~11 s of the 60 s budget | ~2 s |

On 20 additional random 16–18-move scrambles: mean length 18.7, worst 21, all solved,
mean 700 points per cube. Full test notes in `SUBMIT-README.md`.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter Kociemba facelet strings) and writes
`/output/<id>/solution.txt` for every instance. Node 22+ (runs as `node /bot/main.ts`).

## License

MIT — see `LICENSE`.
