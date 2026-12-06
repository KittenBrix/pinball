/**
 * Q16.16 fixed-point math.
 *
 * Every simulation value is an int32 holding (real value * 65536).
 * Only integer-exact operations are used, so results are bit-identical on every
 * JS engine and CPU, and the same code can later be ported to C/Rust/GDScript.
 *
 * Rules for code in the sim package:
 *  - never use Math.sin/cos/tan/atan2/pow/exp/log or Math.random in game logic
 *  - keep intermediate products below 2^53 (they are exact doubles), then wrap
 *    back to int32 with `| 0`
 */
import { SIN_QUARTER, SIN_QUARTER_STEPS } from "./trigTable.ts";

export type Fx = number; // int32, Q16.16

export const FX_SHIFT = 16;
export const FX_ONE: Fx = 1 << FX_SHIFT;
export const FX_HALF: Fx = FX_ONE >> 1;

/** Angles are int32 "turn units": 65536 per full turn. */
export const TURN = 65536;

/** Authoring-time only: convert a plain number to fixed. Deterministic (exact rounding). */
export function fx(n: number): Fx {
  return Math.round(n * FX_ONE) | 0;
}

/** Debug/render only: never feed the result back into the sim. */
export function toFloat(a: Fx): number {
  return a / FX_ONE;
}

/** Degrees (authoring) to turn units. */
export function deg(d: number): number {
  return Math.round((d / 360) * TURN) | 0;
}

/** Exact (a*b)>>16 with floor rounding, without exceeding 2^53. */
export function fmul(a: Fx, b: Fx): Fx {
  const al = a & 0xffff; // unsigned low 16 bits
  const ah = a >> 16; // signed high part
  return (ah * b + Math.floor((al * b) / 65536)) | 0;
}

/** (a<<16)/b truncated toward zero. IEEE division is correctly rounded, hence deterministic. */
export function fdiv(a: Fx, b: Fx): Fx {
  if (b === 0) return a >= 0 ? 0x7fffffff : -0x7fffffff;
  return Math.trunc((a * 65536) / b) | 0;
}

/** Integer square root (floor) of a non-negative integer < 2^53. */
export function isqrt(n: number): number {
  if (n <= 0) return 0;
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}

/** Square root of a fixed value. */
export function fsqrt(a: Fx): Fx {
  return isqrt(a * 65536) | 0;
}

/** Length of a raw vector; result is in the same units as the inputs. */
export function vlen(x: Fx, y: Fx): Fx {
  return isqrt(x * x + y * y) | 0;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sinQuarter(w: number): Fx {
  // w in [0, 16384]
  const i = w >> 4;
  const f = w & 15;
  const a = SIN_QUARTER[i]!;
  if (f === 0 || i >= SIN_QUARTER_STEPS) return a;
  const b = SIN_QUARTER[i + 1]!;
  return (a + (((b - a) * f) >> 4)) | 0;
}

/** sin of an angle in turn units, Q16.16 result. */
export function fsin(angle: number): Fx {
  const a = angle & 0xffff;
  const q = a >> 14;
  const w = a & 0x3fff;
  switch (q) {
    case 0: return sinQuarter(w);
    case 1: return sinQuarter(16384 - w);
    case 2: return -sinQuarter(w) | 0;
    default: return -sinQuarter(16384 - w) | 0;
  }
}

export function fcos(angle: number): Fx {
  return fsin(angle + 16384);
}

/** Convert an angle delta in turn units to radians (Q16.16). 2*pi*65536 = 411775 (rounded). */
export function turnToRad(units: number): Fx {
  return Math.trunc((units * 411775) / 65536) | 0;
}
