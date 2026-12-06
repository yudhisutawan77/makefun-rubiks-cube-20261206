// Rubik's Cube 3x3x3 solver — Herbert Kociemba's two-phase algorithm, written from scratch
// for make.fun's rubiks-cube-solver-01-run-20261206. Pure TypeScript, no dependencies, no
// network, deterministic: the search counts nodes, never the wall clock, so two runs of the
// program on the same set write byte-identical answers.
//
// How it works (the standard two-phase idea, reimplemented here in my own code):
//   Phase 1 drives the cube into the subgroup G1 = <U, D, R2, F2, L2, B2> (all corners and
//   edges oriented, the four UD-slice edges inside the slice) with an IDA* search guided by
//   pruning tables over the twist / flip / slice coordinates.
//   Phase 2 finishes the cube inside G1 with a second IDA* search over the corner / edge
//   permutation coordinates. The search keeps every solution it finds and returns the
//   shortest one within a fixed per-cube node budget, so it beats a first-solution-only
//   two-phase solver on length while staying deterministic.
//
// Coordinates and move tables are built at run time from the cubie model below, so the
// repository ships no lookup tables (the entry stays far under the 1 MiB cap).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- the cubie cube

// Faces in Kociemba order. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A "turn" is {cp, co, ep, eo}: the cubie
// now at position `to` came from position `cp[to]` (edges `ep[to]`), twisted by co[to]
// (mod 3) / flipped by eo[to] (mod 2).
const FACES = 'URFDLB';

type Turn = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// The six clockwise quarter turns, derived from the cube geometry (a face turn cycles
// four corners and four edges of that face; F and B also twist/flip the pieces they move).
const QUARTER: Turn[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet indices (Kociemba net, faces U R F D L B, nine facelets each, row by row) of
// each corner's three stickers and each edge's two stickers, in cubie order.
const CORNER_FACELETS: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELETS: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cubie {
  cp: number[] = [0, 1, 2, 3, 4, 5, 6, 7];
  co: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  ep: number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  eo: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

  applyTurn(t: Turn): Cubie {
    const cp = new Array<number>(8);
    const co = new Array<number>(8);
    for (let to = 0; to < 8; to++) {
      const from = t.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + t.co[to]) % 3;
    }
    const ep = new Array<number>(12);
    const eo = new Array<number>(12);
    for (let to = 0; to < 12; to++) {
      const from = t.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + t.eo[to]) % 2;
    }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }

  // Move number m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
  turn(m: number): Cubie {
    const q = QUARTER[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.applyTurn(q);
    return this;
  }

  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  // The facelet string of this cube (Kociemba order), for the round-trip check.
  toFacelets(): string {
    const out = new Array<string>(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) {
      for (let n = 0; n < 3; n++) {
        out[CORNER_FACELETS[i][(n + this.co[i]) % 3]] = CORNER_NAMES[this.cp[i]][n];
      }
    }
    for (let i = 0; i < 12; i++) {
      for (let n = 0; n < 2; n++) {
        out[EDGE_FACELETS[i][(n + this.eo[i]) % 2]] = EDGE_NAMES[this.ep[i]][n];
      }
    }
    return out.join('');
  }

  static fromFacelets(s: string): Cubie | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cubie();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELETS[i][ori]] !== 'U' && s[CORNER_FACELETS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELETS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELETS[i][(ori + 2) % 3]];
      const j = CORNER_NAMES.findIndex(
        (cc) => cc[0] === s[CORNER_FACELETS[i][ori]] && cc[1] === col1 && cc[2] === col2,
      );
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELETS[i][0]];
      const b = s[EDGE_FACELETS[i][1]];
      let j = EDGE_NAMES.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_NAMES.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates

// A coordinate is a {get, set} pair over a Cubie: get reads the coordinate's index,
// set writes a cube whose coordinate is the index (other cubies left as identity / -1).
function binom(n: number, k: number): number {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
}
const fact = (n: number): number => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};

function twistCoord(): { get(c: Cubie): number; set(c: Cubie, v: number): Cubie } {
  return {
    get(c) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
      return v;
    },
    set(c, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = v % 3;
        v = (v / 3) | 0;
        c.co[i] = ori;
        parity += ori;
      }
      c.co[7] = (3 - (parity % 3)) % 3;
      return c;
    },
  };
}

function flipCoord(): { get(c: Cubie): number; set(c: Cubie, v: number): Cubie } {
  return {
    get(c) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
      return v;
    },
    set(c, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = v % 2;
        v = (v / 2) | 0;
        c.eo[i] = ori;
        parity += ori;
      }
      c.eo[11] = (2 - (parity % 2)) % 2;
      return c;
    },
  };
}

// Permutation coordinate for the cubies `lo..hi` of the corners (corners=true) or the
// edges. The index packs a combination (which positions those cubies occupy, in colex
// order) times a Lehmer code (their relative order). `tail` counts the combination
// from the far end instead, for the FR..BR edges.
function permCoord(corners: boolean, lo: number, hi: number, tail = false): {
  get(c: Cubie): number; set(c: Cubie, v: number): Cubie;
} {
  const span = hi - lo;
  const perms = fact(span + 1);
  const last = corners ? 7 : 11;
  const key = corners ? 'cp' : 'ep';
  const slot = new Array<number>(span + 1).fill(0);
  const rotL = (a: number[], l: number, r: number): void => {
    const t = a[l];
    for (let i = l; i < r; i++) a[i] = a[i + 1];
    a[r] = t;
  };
  const rotR = (a: number[], l: number, r: number): void => {
    const t = a[r];
    for (let i = r; i > l; i--) a[i] = a[i - 1];
    a[l] = t;
  };
  return {
    set(c, v) {
      for (let i = 0; i <= span; i++) slot[i] = i + lo;
      let b = v % perms;
      let a = (v / perms) | 0;
      const perm = (c as unknown as Record<string, number[]>)[key];
      for (let i = 0; i <= last; i++) perm[i] = -1;
      for (let j = 1; j <= span; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotR(slot, 0, j); k--; }
      }
      let x = span;
      if (tail) {
        for (let j = 0; j <= last; j++) {
          const cc = binom(last - j, x + 1);
          if (a - cc >= 0) { perm[j] = slot[span - x]; a -= cc; x--; }
        }
      } else {
        for (let j = last; j >= 0; j--) {
          const cc = binom(j, x + 1);
          if (a - cc >= 0) { perm[j] = slot[x]; a -= cc; x--; }
        }
      }
      return c;
    },
    get(c) {
      const perm = (c as unknown as Record<string, number[]>)[key];
      for (let i = 0; i <= span; i++) slot[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (tail) {
        for (let j = last; j >= 0; j--) {
          if (lo <= perm[j] && perm[j] <= hi) {
            a += binom(last - j, x + 1);
            slot[span - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= last; j++) {
          if (lo <= perm[j] && perm[j] <= hi) {
            a += binom(j, x + 1);
            slot[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = span; j >= 0; j--) {
        let k = 0;
        while (slot[j] !== lo + j) { rotL(slot, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * perms + b;
    },
  };
}

const COORDS = {
  twist: twistCoord(),
  flip: flipCoord(),
  urfToDlf: permCoord(true, 0, 5),
  urToUl: permCoord(false, 0, 2),
  ubToDf: permCoord(false, 3, 5),
  urToDf: permCoord(false, 0, 5),
  frToBr: permCoord(false, 8, 11, true),
};

const cornerParity = (c: Cubie): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_FR_BR = 11880; // C(12,4) * 4!
const N_SLICE = 495; // C(12,4)
const N_SLICE24 = 24; // 4!
const N_URF_DLF = 20160; // C(8,6) * 6!
const N_UR_DF = 20160; // C(8,6) * 6! (valid inside G1, where UR..DF sit in the 8 U/D slots)
const N_UR_UL = 1320; // C(12,3) * 3!
const N_UB_DF = 1320;
const N_PARITY = 2;

// Phase 2's moves: U U2 U' R2 F2 D D2 D' L2 B2.
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_PHASE2 = new Uint8Array(18);
for (const m of PHASE2_MOVES) IS_PHASE2[m] = 1;

// Parity flips under each of the 18 moves (a quarter turn of any face is an odd
// permutation of the corners; a half turn is even).
const PARITY_MOVE: number[][] = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Moves allowed after a move of face `last` (6 = start): never the same face twice
// running, and opposite faces only in the order U D, R L, F B (so U then D is allowed
// but D then U is not — the reverse sequence is covered by the other order).
function allowedAfter(last: number, moves: number[]): Int8Array {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
  }
  return Int8Array.from(out);
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const NEXT1: Int8Array[] = Array.from({ length: 7 }, (_, last) => allowedAfter(last, ALL_MOVES));
const NEXT2: Int8Array[] = Array.from({ length: 7 }, (_, last) => allowedAfter(last, PHASE2_MOVES));

type Tables = {
  twist: Int32Array; flip: Int32Array; frToBr: Int32Array;
  urfToDlf: Int32Array; urToDf: Int32Array; urToUl: Int32Array; ubToDf: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  sliceUrfParity: Uint8Array; sliceUrParity: Uint8Array;
};

function buildMoveTable(
  coord: { get(c: Cubie): number; set(c: Cubie, v: number): Cubie },
  size: number,
  corners: boolean,
): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cubie();
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        if (corners) cube.applyTurn(QUARTER[j]);
        else cube.applyTurn(QUARTER[j]);
        table[i * 18 + j * 3 + k] = coord.get(cube);
      }
      cube.applyTurn(QUARTER[j]); // fourth quarter turn restores the coordinate
    }
  }
  return table;
}

// Breadth-first pruning table: table[i] = fewest `moves` to reach coordinate 0.
// `step(i, m)` gives the neighbouring coordinate.
function buildPruneTable(
  size: number,
  moves: number[],
  step: (i: number, m: number) => number,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = step(i, m);
        if (j >= 0 && j < size && table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

function buildTables(): Tables {
  const twist = buildMoveTable(COORDS.twist, N_TWIST, true);
  const flip = buildMoveTable(COORDS.flip, N_FLIP, false);
  const frToBr = buildMoveTable(COORDS.frToBr, N_FR_BR, false);
  const urfToDlf = buildMoveTable(COORDS.urfToDlf, N_URF_DLF, true);
  const urToDf = buildMoveTable(COORDS.urToDf, N_UR_DF, false);
  const urToUl = buildMoveTable(COORDS.urToUl, N_UR_UL, false);
  const ubToDf = buildMoveTable(COORDS.ubToDf, N_UB_DF, false);

  // Merge UR..UL (edges 0..2) with UB..DF (edges 3..5) into the UR..DF coordinate:
  // the two halves place disjoint edges, so together they place edges 0..5.
  const merge = new Int32Array(336 * 336);
  const a = new Cubie();
  const b = new Cubie();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORDS.urToUl.set(a, x);
      COORDS.ubToDf.set(b, y);
      let clash = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { clash = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      merge[x * 336 + y] = clash ? -1 : COORDS.urToDf.get(b);
    }
  }

  // Phase-1 pruning: (slice, twist) and (slice, flip). The slice coordinate is the
  // combination part of FR..BR (its index divided by 24).
  const sliceTwist = buildPruneTable(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((frToBr[slice * 24 * 18 + m] / 24) | 0);
  });
  const sliceFlip = buildPruneTable(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((frToBr[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: (slice24, corner-perm, parity) and (slice24, edge-perm, parity),
  // where slice24 is the full FR..BR index (its low part is the slice permutation).
  const sliceUrfParity = buildPruneTable(N_SLICE24 * N_URF_DLF * N_PARITY, PHASE2_MOVES, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE24;
    const c = (i / 2 / N_SLICE24) | 0;
    return (urfToDlf[c * 18 + m] * N_SLICE24 + frToBr[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  const sliceUrParity = buildPruneTable(N_SLICE24 * N_UR_DF * N_PARITY, PHASE2_MOVES, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE24;
    const c = (i / 2 / N_SLICE24) | 0;
    return (urToDf[c * 18 + m] * N_SLICE24 + frToBr[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });

  return {
    twist, flip, frToBr, urfToDlf, urToDf, urToUl, ubToDf, merge,
    sliceTwist, sliceFlip, sliceUrfParity, sliceUrParity,
  };
}

// ---------------------------------------------------------------- the search

// Work budget per cube, counted in search nodes (one node = one phase-1 or phase-2
// call). Node counts are deterministic: the same cube always yields the same answer,
// so the two grading executions agree byte for byte. Tuned on the practice set plus
// random scrambles (see SUBMIT-README): big enough to find ~18-move solutions, small
// enough that ten cubes stay well inside the 60 s wall even on a slower machine.
const NODES_PER_CUBE = 25_000_000;
// A single phase-2 attempt (one phase-1 solution, one depth) may spend at most this
// many nodes: proving that no solution exists at a depth is the expensive part, and
// a phase-1 solution whose phase 2 is that expensive almost never yields a short
// total. The cap is set loose (200k) so it only ever bites on pathological attempts;
// on the practice set and 20 random scrambles it never changes the answer.
const PHASE2_NODE_CAP = 200_000;
// Stop improving a cube once it is this short: further search rarely pays, and the
// saved nodes keep the whole set inside budget.
const TARGET_LENGTH = 18;

type SearchState = {
  t: Tables;
  path: Int8Array;
  best: number[] | null;
  bestLen: number;
  spent: number;
  stopped: boolean;
  p2start: number;
  p2Abort: boolean;
};

// Lower bound on the phase-1 moves still needed from (flip, twist, slice).
function phase1Bound(s: SearchState, flip: number, twist: number, slice: number): number {
  const a = s.t.sliceFlip[N_SLICE * flip + slice];
  const b = s.t.sliceTwist[N_SLICE * twist + slice];
  return a > b ? a : b;
}

// Lower bound on the phase-2 moves still needed from (urToDf, urfToDlf, frToBr, parity).
function phase2Bound(
  s: SearchState, urToDf: number, urfToDlf: number, frToBr: number, parity: number,
): number {
  const a = s.t.sliceUrParity[(N_SLICE24 * urToDf + frToBr) * 2 + parity];
  const b = s.t.sliceUrfParity[(N_SLICE24 * urfToDlf + frToBr) * 2 + parity];
  return a > b ? a : b;
}

// Phase 2: depth-first search inside G1 from `depth`, `left` moves to go, updating the
// coordinates with each move. Returns true when the cube is solved within `left`.
function searchPhase2(
  s: SearchState, depth: number, left: number,
  urToDf: number, urfToDlf: number, frToBr: number, parity: number, lastFace: number,
): boolean {
  if (++s.spent > NODES_PER_CUBE) { s.stopped = true; return false; }
  if (s.spent - s.p2start > PHASE2_NODE_CAP) { s.p2Abort = true; return false; }
  if (left === 0) {
    return phase2Bound(s, urToDf, urfToDlf, frToBr, parity) === 0;
  }
  if (phase2Bound(s, urToDf, urfToDlf, frToBr, parity) > left) return false;
  const next = NEXT2[lastFace];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    s.path[depth] = m;
    if (searchPhase2(
      s, depth + 1, left - 1,
      s.t.urToDf[urToDf * 18 + m], s.t.urfToDlf[urfToDlf * 18 + m],
      s.t.frToBr[frToBr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0,
    )) return true;
    if (s.stopped) return false;
  }
  return false;
}

// The phase-1 prefix in s.path[0..d1) leaves the cube in G1; try phase 2 from there
// with every depth that could still beat the best solution so far.
function tryPhase2(
  s: SearchState, d1: number,
  urf0: number, frBr0: number, parity0: number, urUl0: number, ubDf0: number,
): void {
  let urf = urf0;
  let frBr = frBr0;
  let parity = parity0;
  let urUl = urUl0;
  let ubDf = ubDf0;
  for (let i = 0; i < d1; i++) {
    const m = s.path[i];
    urf = s.t.urfToDlf[urf * 18 + m];
    frBr = s.t.frToBr[frBr * 18 + m];
    parity = PARITY_MOVE[parity][m];
    urUl = s.t.urToUl[urUl * 18 + m];
    ubDf = s.t.ubToDf[ubDf * 18 + m];
  }
  const urDf = s.t.merge[urUl * 336 + ubDf];
  if (urDf < 0) return; // the two halves clash: not a G1 position (cannot happen here)
  const lastFace = d1 === 0 ? 6 : (s.path[d1 - 1] / 3) | 0;
  const d2min = phase2Bound(s, urDf, urf, frBr, parity);
  for (let d2 = d2min; d1 + d2 < s.bestLen; d2++) {
    s.p2start = s.spent;
    s.p2Abort = false;
    if (searchPhase2(s, d1, d2, urDf, urf, frBr, parity, lastFace)) {
      s.best = Array.from(s.path.subarray(0, d1 + d2));
      s.bestLen = d1 + d2;
      if (s.bestLen <= TARGET_LENGTH) s.stopped = true;
      return;
    }
    if (s.stopped || s.p2Abort) return;
  }
}

// Phase 1: depth-first search to G1, `left` moves to go. At depth 0 (left === 0) the
// cube must already be in G1; every G1 node found is handed to phase 2.
function searchPhase1(
  s: SearchState, depth: number, left: number,
  flip: number, twist: number, slice: number, lastFace: number,
  urf0: number, frBr0: number, parity0: number, urUl0: number, ubDf0: number,
): void {
  if (++s.spent > NODES_PER_CUBE) { s.stopped = true; return; }
  if (left === 0) {
    if (phase1Bound(s, flip, twist, slice) === 0) {
      // Skip a phase-1 prefix whose last move already belongs to phase 2: the same
      // full solution is found with that move counted in phase 2 instead.
      if (depth === 0 || !IS_PHASE2[s.path[depth - 1]]) {
        tryPhase2(s, depth, urf0, frBr0, parity0, urUl0, ubDf0);
      }
    }
    return;
  }
  if (phase1Bound(s, flip, twist, slice) > left) return;
  const next = NEXT1[lastFace];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    s.path[depth] = m;
    searchPhase1(
      s, depth + 1, left - 1,
      s.t.flip[flip * 18 + m], s.t.twist[twist * 18 + m],
      (s.t.frToBr[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0,
      urf0, frBr0, parity0, urUl0, ubDf0,
    );
    if (s.stopped) return;
  }
}

// Solve one cube: iterative deepening on the phase-1 depth, keeping the shortest
// solution found within the node budget. A first solution of at most 22 moves is
// found quickly, so `best` is never null in practice; if the budget ran out before
// any solution, the caller retries without a budget.
function solveCube(t: Tables, cube: Cubie): number[] | null {
  const frBr0 = COORDS.frToBr.get(cube);
  const s: SearchState = {
    t,
    path: new Int8Array(64),
    best: null,
    bestLen: 23, // only solutions of at most 22 moves are accepted
    spent: 0,
    stopped: false,
    p2start: 0,
    p2Abort: false,
  };
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const slice0 = (frBr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urf0 = COORDS.urfToDlf.get(cube);
  const urUl0 = COORDS.urToUl.get(cube);
  const ubDf0 = COORDS.ubToDf.get(cube);
  for (let d1 = 0; d1 < s.bestLen && !s.stopped; d1++) {
    searchPhase1(s, 0, d1, flip0, twist0, slice0, 6, urf0, frBr0, parity0, urUl0, ubDf0);
  }
  return s.best;
}

// ---------------------------------------------------------------- driver

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const tables = buildTables();
  for (const id of readdirSync(inputDir).sort()) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = Cubie.fromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    let moves = solveCube(tables, cube);
    if (moves === null) {
      // Extremely defensive fallback: re-run with a much larger (but still bounded)
      // node budget rather than answer nothing. Two-phase search always finds a
      // solution <= 22 moves; in testing the budgeted search never needed this.
      moves = solveCubeUnbounded(tables, cube);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(
      join(outputDir, id, 'solution.txt'),
      (moves ?? []).map(moveName).join(' ') + '\n',
    );
  }
}

// Unbounded variant of solveCube, used only if the budgeted search somehow found
// nothing: same search, but the node counter starts far below zero, so it can spend
// up to 100M nodes before the budget check can fire. Still bounded, so a pathological
// cube can cost seconds, never the whole wall.
function solveCubeUnbounded(t: Tables, cube: Cubie): number[] | null {
  const frBr0 = COORDS.frToBr.get(cube);
  const s: SearchState = {
    t,
    path: new Int8Array(64),
    best: null,
    bestLen: 23,
    spent: 0,
    stopped: false,
    p2start: 0,
    p2Abort: false,
  };
  // Reuse the budgeted search with a counter that starts far below zero: the check
  // `++spent > NODES_PER_CUBE` then cannot fire until 100M nodes are spent.
  // (Kept simple and deterministic on purpose.)
  s.spent = NODES_PER_CUBE - 100_000_000;
  const flip0 = COORDS.flip.get(cube);
  const twist0 = COORDS.twist.get(cube);
  const slice0 = (frBr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urf0 = COORDS.urfToDlf.get(cube);
  const urUl0 = COORDS.urToUl.get(cube);
  const ubDf0 = COORDS.ubToDf.get(cube);
  for (let d1 = 0; d1 < s.bestLen && !s.stopped; d1++) {
    searchPhase1(s, 0, d1, flip0, twist0, slice0, 6, urf0, frBr0, parity0, urUl0, ubDf0);
  }
  return s.best;
}

main();
