/**
 * The complete simulation state is ONE Int32Array.
 *
 * Save = copy the array. Restore = copy it back. Hash = hash the array.
 * Anything that affects future simulation (RNG, cooldowns, XP, ...) must live
 * here; anything that does not (particles, sounds, camera) must not.
 */
import { MAX_PLAYERS } from "./input.ts";
import { hashInts } from "./hash.ts";
import { seedRng } from "./rng.ts";
import type { CompiledTable } from "./table.ts";
import { FLIPPER_STRIDE } from "./table.ts";

// header
export const H_TICK = 0;
export const H_RNG = 1;
export const H_PLAYERS = 2;
export const H_LAUNCH_CD = 3;
export const HEADER_SIZE = 8; // a few spare slots for future fields (add any new field to snapshot.ts too)

// ball record
export const B_ACTIVE = 0;
export const B_X = 1;
export const B_Y = 2;
export const B_VX = 3;
export const B_VY = 4;
export const B_LAST_PLAYER = 5; // who touched it last (for score/XP credit)
export const B_LAYER = 6; // 0 = playfield; higher = ramps / upper playfields
export const B_ZONES = 7; // bitmask: which of the first 32 zones the ball was inside last step
export const BALL_STRIDE = 8;

// flipper record
export const F_ANGLE = 0;
export const F_ANGVEL = 1; // turn units per physics step
export const FLIPPER_STATE_STRIDE = 2;

// player record
export const P_SCORE = 0;
export const P_XP = 1;
export const P_LEVEL = 2;
export const P_PREV_INPUT = 3;
export const PLAYER_STRIDE = 4;

export interface Layout {
  size: number;
  balls: number;
  flippers: number;
  bumperFlash: number;
  puncherCooldown: number;
  players: number;
  maxBalls: number;
  flipperCount: number;
  bumperCount: number;
  puncherCount: number;
}

export function makeLayout(t: CompiledTable): Layout {
  const flipperCount = t.flippers.length / FLIPPER_STRIDE;
  const bumperCount = t.def.bumpers.length;
  const puncherCount = t.def.punchers.length;
  let o = HEADER_SIZE;
  const balls = o; o += t.maxBalls * BALL_STRIDE;
  const flippers = o; o += flipperCount * FLIPPER_STATE_STRIDE;
  const bumperFlash = o; o += bumperCount;
  const puncherCooldown = o; o += puncherCount;
  const players = o; o += MAX_PLAYERS * PLAYER_STRIDE;
  return { size: o, balls, flippers, bumperFlash, puncherCooldown, players, maxBalls: t.maxBalls, flipperCount, bumperCount, puncherCount };
}

export function createState(t: CompiledTable, L: Layout, seed: number, playerCount: number): Int32Array {
  const s = new Int32Array(L.size);
  s[H_RNG] = seedRng(seed);
  s[H_PLAYERS] = Math.max(1, Math.min(MAX_PLAYERS, playerCount | 0));
  for (let i = 0; i < L.flipperCount; i++) {
    s[L.flippers + i * FLIPPER_STATE_STRIDE + F_ANGLE] = t.flippers[i * FLIPPER_STRIDE + 4]!; // rest angle
  }
  return s;
}

export function saveState(s: Int32Array, into?: Int32Array): Int32Array {
  if (into && into.length === s.length) { into.set(s); return into; }
  return s.slice();
}

export function restoreState(dst: Int32Array, snapshot: Int32Array): void {
  dst.set(snapshot);
}

export function hashState(s: Int32Array): string {
  return hashInts(s);
}
