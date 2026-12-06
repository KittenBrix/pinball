/**
 * The simulation state as editable JSON.
 *
 * The live state is one Int32Array of fixed-point numbers. A snapshot spells
 * it out field by field in real units (mm, mm/s, degrees, degrees/s, ticks),
 * so a save can be read and edited by hand: move a ball, give it a velocity,
 * reset a cooldown. Encoding is exact: decode(encode(state)) gives back the
 * identical array (fixed-point values are exact binary fractions and survive
 * JSON; divisions are undone by rounding to the nearest step). Hand-typed
 * values snap to the sim's resolution: positions 1/65536 mm, velocities
 * 240/65536 ≈ 0.004 mm/s, angles 360/65536 ≈ 0.0055°.
 *
 * Not stored, because the sim does not keep them: accelerations (gravity and
 * zone forces are recomputed each step from position and tick) and impulses
 * (bumper kicks, flipper hits, punchers are applied instantly). Zone on/off
 * cycles are derived from the tick. Edit velocities to test their effects.
 */
import { fx, toFloat, TURN } from "./fixed.ts";
import { STEP_RATE, type CompiledTable } from "./table.ts";
import { MAX_PLAYERS } from "./input.ts";
import {
  type Layout, H_TICK, H_RNG, H_PLAYERS, H_LAUNCH_CD,
  BALL_STRIDE, B_ACTIVE, B_X, B_Y, B_VX, B_VY, B_LAST_PLAYER, B_LAYER, B_ZONES,
  FLIPPER_STATE_STRIDE, F_ANGLE, F_ANGVEL, PLAYER_STRIDE, P_SCORE, P_XP, P_LEVEL, P_PREV_INPUT,
} from "./state.ts";

export const SNAPSHOT_FORMAT = 1;

export interface BallSnapshot {
  /** false = empty slot; set true (with a position) to put a ball on the table */
  active: boolean;
  /** centre, mm (x right, y towards the drain) */
  x: number;
  y: number;
  /** velocity, mm/s */
  vx: number;
  vy: number;
  /** 0 = playfield, higher = ramps / upper levels */
  layer: number;
  /** player index credited for hits */
  lastPlayer: number;
  /** bitmask of the first 32 zones the ball was inside last step (enter triggers fire on 0 -> 1) */
  zonesInside: number;
}

export interface SimSnapshot {
  format: number;
  units: string;
  /** ticks stepped so far (60 per second) */
  tick: number;
  /** random generator state; together with the inputs it decides every random roll */
  rng: number;
  playerCount: number;
  /** ticks until the plunger can fire again */
  launchCooldown: number;
  players: { score: number; xp: number; level: number; /** buttons held last tick (edge detection) */ heldInput: number }[];
  balls: BallSnapshot[];
  flippers: { /** degrees, 0 = pointing right, positive = clockwise (y down) */ angleDeg: number; /** degrees per second */ angularVelocity: number }[];
  /** ticks left on each bumper's hit flash (a bumper can't kick again while it flashes) */
  bumperFlash: number[];
  /** ticks until each puncher can fire again */
  puncherCooldown: number[];
}

const STEP_DEG = 360 / TURN;
const mmps = (v: number) => toFloat(v) * STEP_RATE;
const fromMmps = (v: number) => fx(v / STEP_RATE);

export function encodeSnapshot(st: Int32Array, L: Layout): SimSnapshot {
  const playerCount = st[H_PLAYERS]!;
  const balls: BallSnapshot[] = [];
  for (let b = 0; b < L.maxBalls; b++) {
    const o = L.balls + b * BALL_STRIDE;
    balls.push({
      active: st[o + B_ACTIVE] !== 0,
      x: toFloat(st[o + B_X]!), y: toFloat(st[o + B_Y]!),
      vx: mmps(st[o + B_VX]!), vy: mmps(st[o + B_VY]!),
      layer: st[o + B_LAYER]!, lastPlayer: st[o + B_LAST_PLAYER]!, zonesInside: st[o + B_ZONES]! >>> 0,
    });
  }
  const flippers = [];
  for (let f = 0; f < L.flipperCount; f++) {
    const o = L.flippers + f * FLIPPER_STATE_STRIDE;
    flippers.push({ angleDeg: st[o + F_ANGLE]! * STEP_DEG, angularVelocity: st[o + F_ANGVEL]! * STEP_DEG * STEP_RATE });
  }
  const players = [];
  for (let p = 0; p < playerCount; p++) {
    const o = L.players + p * PLAYER_STRIDE;
    players.push({ score: st[o + P_SCORE]!, xp: st[o + P_XP]!, level: st[o + P_LEVEL]!, heldInput: st[o + P_PREV_INPUT]! });
  }
  return {
    format: SNAPSHOT_FORMAT,
    units: "positions mm, velocities mm/s, angles degrees, angular velocity degrees/s, timers in ticks (60 per second)",
    tick: st[H_TICK]!, rng: st[H_RNG]!, playerCount, launchCooldown: st[H_LAUNCH_CD]!,
    players, balls, flippers,
    bumperFlash: Array.from({ length: L.bumperCount }, (_, i) => st[L.bumperFlash + i]!),
    puncherCooldown: Array.from({ length: L.puncherCount }, (_, i) => st[L.puncherCooldown + i]!),
  };
}

/** Thrown when a snapshot doesn't fit the table (wrong counts) or has bad values. */
export class SnapshotError extends Error {}

/** Build a state array from a snapshot. Throws SnapshotError with a readable message if it doesn't fit. */
export function decodeSnapshot(s: SimSnapshot, t: CompiledTable, L: Layout): Int32Array {
  const fail = (msg: string): never => { throw new SnapshotError(msg); };
  if (!s || typeof s !== "object") fail("snapshot is missing");
  if (s.format !== SNAPSHOT_FORMAT) fail(`snapshot format ${s.format} is not supported (expected ${SNAPSHOT_FORMAT})`);
  const int = (v: unknown, what: string): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} must be a number`);
    return Math.round(v as number) | 0;
  };
  const num = (v: unknown, what: string): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) fail(`${what} must be a number`);
    return v as number;
  };
  const list = <T,>(v: T[] | undefined, n: number, what: string): T[] => {
    if (!Array.isArray(v)) fail(`${what} must be a list`);
    if (v!.length !== n) fail(`${what} has ${v!.length} entries but table ${t.def.id} has ${n}`);
    return v!;
  };

  const st = new Int32Array(L.size);
  st[H_TICK] = int(s.tick, "tick");
  st[H_RNG] = int(s.rng, "rng");
  if (st[H_RNG] === 0) fail("rng must not be 0");
  const players = int(s.playerCount, "playerCount");
  if (players < 1 || players > MAX_PLAYERS) fail(`playerCount must be 1..${MAX_PLAYERS}`);
  st[H_PLAYERS] = players;
  st[H_LAUNCH_CD] = int(s.launchCooldown, "launchCooldown");

  list(s.players, players, "players").forEach((p, i) => {
    const o = L.players + i * PLAYER_STRIDE;
    st[o + P_SCORE] = int(p.score, `players[${i}].score`);
    st[o + P_XP] = int(p.xp, `players[${i}].xp`);
    st[o + P_LEVEL] = int(p.level, `players[${i}].level`);
    st[o + P_PREV_INPUT] = int(p.heldInput ?? 0, `players[${i}].heldInput`);
  });
  list(s.balls, L.maxBalls, "balls").forEach((b, i) => {
    const o = L.balls + i * BALL_STRIDE;
    st[o + B_ACTIVE] = b.active ? 1 : 0;
    st[o + B_X] = fx(num(b.x, `balls[${i}].x`));
    st[o + B_Y] = fx(num(b.y, `balls[${i}].y`));
    st[o + B_VX] = fromMmps(num(b.vx, `balls[${i}].vx`));
    st[o + B_VY] = fromMmps(num(b.vy, `balls[${i}].vy`));
    st[o + B_LAYER] = int(b.layer ?? 0, `balls[${i}].layer`);
    st[o + B_LAST_PLAYER] = int(b.lastPlayer ?? 0, `balls[${i}].lastPlayer`);
    st[o + B_ZONES] = int(b.zonesInside ?? 0, `balls[${i}].zonesInside`);
  });
  list(s.flippers, L.flipperCount, "flippers").forEach((f, i) => {
    const o = L.flippers + i * FLIPPER_STATE_STRIDE;
    st[o + F_ANGLE] = Math.round(num(f.angleDeg, `flippers[${i}].angleDeg`) / STEP_DEG) | 0;
    st[o + F_ANGVEL] = Math.round(num(f.angularVelocity, `flippers[${i}].angularVelocity`) / STEP_DEG / STEP_RATE) | 0;
  });
  list(s.bumperFlash, L.bumperCount, "bumperFlash").forEach((v, i) => { st[L.bumperFlash + i] = int(v, `bumperFlash[${i}]`); });
  list(s.puncherCooldown, L.puncherCount, "puncherCooldown").forEach((v, i) => { st[L.puncherCooldown + i] = int(v, `puncherCooldown[${i}]`); });
  return st;
}
