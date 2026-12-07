/**
 * One simulation tick = SUBSTEPS physics steps.
 *
 * Determinism notes:
 *  - All state is int32 (Q16.16). Wide intermediates (dot products of long
 *    walls) use doubles: ECMAScript requires + - * / and Math.sqrt to be
 *    correctly rounded IEEE-754, so these are still bit-identical on every
 *    engine. Results are always truncated back to int32 before being stored.
 *  - A native port (C/Rust) must use int64/int128 maths or the same double ops
 *    with FMA contraction disabled.
 *  - Iteration order is fixed (array order), never object/Map/Set order.
 */
import { fmul, fdiv, vlen, fsin, fcos, turnToRad, FX_ONE, clamp, type Fx } from "./fixed.ts";
import { IN_LAUNCH, type TickInputs } from "./input.ts";
import { nextRng, rngRange } from "./rng.ts";
import {
  SUBSTEPS, speed, dutyOn, pointInPolygon, type CompiledTable,
  WALL_STRIDE, POST_STRIDE, BUMPER_STRIDE, FLIPPER_STRIDE, PUNCHER_STRIDE, ZONE_STRIDE, MAX_TRIGGER_ZONES, RAIL_STRIDE,
  Z_VSTART, Z_VCOUNT, Z_MINX, Z_MINY, Z_MAXX, Z_MAXY, Z_FX, Z_FY, Z_MAG_X, Z_MAG_Y, Z_MAG_STRENGTH, Z_MAG_RADIUS,
  Z_DAMPING, Z_ACT_MODE, Z_ACT_A, Z_ACT_B, Z_ACT_C, Z_SET_LAYER, Z_DRAIN, Z_SCORE, Z_XP, Z_LAYERS, Z_DIR_X, Z_DIR_Y,
  ACT_DUTY, ACT_BUTTON,
} from "./table.ts";
import {
  type Layout, H_TICK, H_RNG, H_PLAYERS, H_LAUNCH_CD,
  B_ACTIVE, B_X, B_Y, B_VX, B_VY, B_LAST_PLAYER, B_LAYER, B_ZONES, BALL_STRIDE,
  F_ANGLE, F_ANGVEL, FLIPPER_STATE_STRIDE,
  P_SCORE, P_XP, P_LEVEL, P_PREV_INPUT, PLAYER_STRIDE,
} from "./state.ts";

export type SimEvent =
  | { type: "launch"; tick: number; player: number; ball: number; speed: Fx }
  | { type: "drain"; tick: number; player: number; ball: number }
  | { type: "bumper"; tick: number; player: number; index: number; score: number; crit: boolean }
  | { type: "punch"; tick: number; player: number; index: number }
  | { type: "levelUp"; tick: number; player: number; level: number }
  | { type: "zoneEnter"; tick: number; player: number; ball: number; zone: number }
  /**
   * A ball struck something. index: wall segment / post / bumper / flipper / other
   * ball index. Speeds are fixed-point per physics step (toFloat(v) * STEP_RATE = mm/s):
   * impact = closing speed along the contact normal, before/after = ball speed.
   * Contacts gentler than MIN_HIT_IMPACT (resting, rolling) are not reported.
   */
  | { type: "hit"; tick: number; ball: number; kind: HitKind; index: number; impact: Fx; before: Fx; after: Fx };

export type HitKind = "wall" | "post" | "bumper" | "flipper" | "ball";

const MAX_MICRO = 16;
const BALL_BALL_RESTITUTION: Fx = 58982; // 0.9
const LAUNCH_COOLDOWN_TICKS = 30;
const BUMPER_FLASH_TICKS = 6;
const CRIT_PERCENT = 10;
/** closing speed below which a contact is resting/rolling, not a reported hit (events only, no physics effect) */
const MIN_HIT_IMPACT: Fx = speed(30);

/** XP needed to reach `level` (RPG hook: tune freely, but it is part of the sim). */
export function xpForLevel(level: number): number {
  return 100 * level * level;
}

/** Advance the state by one tick. `events`, if given, receives presentation events (not part of state). */
export function step(st: Int32Array, t: CompiledTable, L: Layout, inputs: TickInputs, events?: SimEvent[]): void {
  const tick = st[H_TICK]!;
  const nPlayers = st[H_PLAYERS]!;
  const r = t.ballR;

  // ---- input edges (per tick)
  for (let p = 0; p < nPlayers; p++) {
    const po = L.players + p * PLAYER_STRIDE;
    const cur = (inputs[p] ?? 0) | 0;
    const rising = cur & ~st[po + P_PREV_INPUT]!;
    if (rising & IN_LAUNCH) tryLaunch(st, t, L, p, tick, events);
    for (let k = 0; k < L.puncherCount; k++) {
      const d = k * PUNCHER_STRIDE;
      if (t.punchers[d + 7] !== p || !(rising & t.punchers[d + 6]!)) continue;
      if (st[L.puncherCooldown + k]! > 0) continue;
      firePuncher(st, t, L, k, p, tick, events);
    }
  }

  // ---- physics substeps
  for (let s = 0; s < SUBSTEPS; s++) {
    // flipper target motion for this substep
    let maxMicro = 1;
    for (let f = 0; f < L.flipperCount; f++) {
      const d = f * FLIPPER_STRIDE;
      const o = L.flippers + f * FLIPPER_STATE_STRIDE;
      const pressed = ((inputs[t.flippers[d + 8]!] ?? 0) & t.flippers[d + 7]!) !== 0;
      const target = pressed ? t.flippers[d + 5]! : t.flippers[d + 4]!;
      const maxStep = t.flippers[d + 6]!;
      const move = clamp(target - st[o + F_ANGLE]!, -maxStep, maxStep);
      st[o + F_ANGVEL] = move;
      // tip travel this step decides how finely we must subdivide
      const tipTravel = fmul(t.flippers[d + 2]!, turnToRad(move < 0 ? -move : move));
      maxMicro = Math.max(maxMicro, Math.ceil(tipTravel / (r >> 1)));
    }

    // forces
    for (let b = 0; b < L.maxBalls; b++) {
      const o = L.balls + b * BALL_STRIDE;
      if (!st[o + B_ACTIVE]) continue;
      st[o + B_VY] = (st[o + B_VY]! + t.gravity) | 0;
      applyZones(st, t, L, o, b, tick, inputs, events);
      if (!st[o + B_ACTIVE]) continue; // drained by a zone
      applyRails(st, t, o);
      // soft speed cap: overspeed drag shrinks the excess over maxSpeed by a
      // fixed fraction per step (exponential decay back to the cap); the drag is
      // proportional to the excess and vanishes at the cap. hardMaxSpeed is an
      // instant clamp that only guards against tunnelling.
      const vx = st[o + B_VX]!, vy = st[o + B_VY]!;
      const sp = vlen(vx, vy);
      if (sp > t.maxSpeed) {
        const capped = sp > t.hardMaxSpeed ? t.hardMaxSpeed : sp;
        const target = t.maxSpeed + fmul(capped - t.maxSpeed, t.overspeedKeep);
        const k = fdiv(target, sp);
        st[o + B_VX] = fmul(vx, k);
        st[o + B_VY] = fmul(vy, k);
      }
      maxMicro = Math.max(maxMicro, Math.ceil(vlen(st[o + B_VX]!, st[o + B_VY]!) / (r >> 1)));
    }

    // micro-steps: nothing moves more than half a ball radius per micro-step,
    // so fast balls and fast flippers cannot pass through each other.
    const n = Math.min(MAX_MICRO, Math.max(1, maxMicro));
    for (let i = 0; i < n; i++) {
      for (let f = 0; f < L.flipperCount; f++) {
        const o = L.flippers + f * FLIPPER_STATE_STRIDE;
        const v = st[o + F_ANGVEL]!;
        st[o + F_ANGLE] = (st[o + F_ANGLE]! + Math.trunc((v * (i + 1)) / n) - Math.trunc((v * i) / n)) | 0;
      }
      for (let b = 0; b < L.maxBalls; b++) {
        const o = L.balls + b * BALL_STRIDE;
        if (!st[o + B_ACTIVE]) continue;
        st[o + B_X] = (st[o + B_X]! + Math.trunc(st[o + B_VX]! / n)) | 0;
        st[o + B_Y] = (st[o + B_Y]! + Math.trunc(st[o + B_VY]! / n)) | 0;
        collideStatic(st, t, L, o, b, tick, events);
      }
      collideBalls(st, t, L, tick, events);
    }

    // drains
    for (let b = 0; b < L.maxBalls; b++) {
      const o = L.balls + b * BALL_STRIDE;
      if (st[o + B_ACTIVE] && st[o + B_Y]! - r > t.drainY) {
        st[o + B_ACTIVE] = 0;
        st[o + B_ZONES] = 0;
        events?.push({ type: "drain", tick, player: st[o + B_LAST_PLAYER]!, ball: b });
      }
    }
  }

  // ---- per-tick timers and bookkeeping
  for (let k = 0; k < L.bumperCount; k++) if (st[L.bumperFlash + k]! > 0) st[L.bumperFlash + k]--;
  for (let k = 0; k < L.puncherCount; k++) if (st[L.puncherCooldown + k]! > 0) st[L.puncherCooldown + k]--;
  if (st[H_LAUNCH_CD]! > 0) st[H_LAUNCH_CD]--;
  for (let p = 0; p < nPlayers; p++) st[L.players + p * PLAYER_STRIDE + P_PREV_INPUT] = (inputs[p] ?? 0) | 0;
  st[H_TICK] = (tick + 1) | 0;
}

// ------------------------------------------------------------------ helpers

function rand(st: Int32Array): number {
  const v = nextRng(st[H_RNG]!);
  st[H_RNG] = v;
  return v;
}

function tryLaunch(st: Int32Array, t: CompiledTable, L: Layout, p: number, tick: number, events?: SimEvent[]): void {
  if (st[H_LAUNCH_CD]! > 0) return;
  let slot = -1;
  for (let b = 0; b < L.maxBalls; b++) if (!st[L.balls + b * BALL_STRIDE + B_ACTIVE]) { slot = b; break; }
  if (slot < 0) return;
  const j = t.launcher.jitter;
  const jitter = j > 0 ? rngRange(rand(st), 2 * j + 1) - j : 0;
  const o = L.balls + slot * BALL_STRIDE;
  st[o + B_ACTIVE] = 1;
  st[o + B_X] = t.launcher.x;
  st[o + B_Y] = t.launcher.y;
  st[o + B_VX] = 0;
  st[o + B_VY] = -(t.launcher.speed + jitter) | 0;
  st[o + B_LAST_PLAYER] = p;
  st[o + B_LAYER] = 0;
  st[o + B_ZONES] = 0;
  st[H_LAUNCH_CD] = LAUNCH_COOLDOWN_TICKS;
  events?.push({ type: "launch", tick, player: p, ball: slot, speed: (t.launcher.speed + jitter) | 0 });
}

function firePuncher(st: Int32Array, t: CompiledTable, L: Layout, k: number, p: number, tick: number, events?: SimEvent[]): void {
  const d = k * PUNCHER_STRIDE;
  const px = t.punchers[d]!, py = t.punchers[d + 1]!, pr = t.punchers[d + 2]!;
  for (let b = 0; b < L.maxBalls; b++) {
    const o = L.balls + b * BALL_STRIDE;
    if (!st[o + B_ACTIVE]) continue;
    if (vlen(st[o + B_X]! - px, st[o + B_Y]! - py) > pr) continue;
    // authored impulse: always feels the same, regardless of incoming speed
    st[o + B_VX] = (st[o + B_VX]! + t.punchers[d + 3]!) | 0;
    st[o + B_VY] = t.punchers[d + 4]!;
    st[o + B_LAST_PLAYER] = p;
  }
  st[L.puncherCooldown + k] = t.punchers[d + 5]!;
  events?.push({ type: "punch", tick, player: p, index: k });
}

export function zoneActive(t: CompiledTable, z: number, tick: number, inputs: TickInputs): boolean {
  const zs = t.zones;
  const mode = zs[z + Z_ACT_MODE]!;
  if (mode === ACT_DUTY) return dutyOn(tick, zs[z + Z_ACT_A]!, zs[z + Z_ACT_B]!, zs[z + Z_ACT_C]!);
  if (mode === ACT_BUTTON) return (((inputs[zs[z + Z_ACT_B]!] ?? 0) | 0) & zs[z + Z_ACT_A]!) !== 0;
  return true;
}

/** Apply every zone containing the ball: forces, magnets, damping, and enter-triggers. */
function applyZones(st: Int32Array, t: CompiledTable, L: Layout, o: number, ball: number, tick: number, inputs: TickInputs, events?: SimEvent[]): void {
  const zs = t.zones;
  const bx = st[o + B_X]!, by = st[o + B_Y]!;
  const layerBit = 1 << st[o + B_LAYER]!;
  const prevMask = st[o + B_ZONES]!;
  let mask = 0;
  for (let z = 0, idx = 0; z < zs.length; z += ZONE_STRIDE, idx++) {
    if (bx < zs[z + Z_MINX]! || bx > zs[z + Z_MAXX]! || by < zs[z + Z_MINY]! || by > zs[z + Z_MAXY]!) continue;
    if (!(zs[z + Z_LAYERS]! & layerBit)) continue;
    if (!pointInPolygon(t.zoneVerts, zs[z + Z_VSTART]!, zs[z + Z_VCOUNT]!, bx, by)) continue;
    if (!zoneActive(t, z, tick, inputs)) continue;

    // continuous effects
    st[o + B_VX] = (st[o + B_VX]! + zs[z + Z_FX]!) | 0;
    st[o + B_VY] = (st[o + B_VY]! + zs[z + Z_FY]!) | 0;
    const radius = zs[z + Z_MAG_RADIUS]!;
    if (radius > 0) {
      const dx = zs[z + Z_MAG_X]! - bx, dy = zs[z + Z_MAG_Y]! - by;
      const d = vlen(dx, dy);
      if (d > 0 && d < radius) {
        const mag = fmul(zs[z + Z_MAG_STRENGTH]!, fdiv(radius - d, radius)); // positive pulls in
        st[o + B_VX] = (st[o + B_VX]! + fmul(fdiv(dx, d), mag)) | 0;
        st[o + B_VY] = (st[o + B_VY]! + fmul(fdiv(dy, d), mag)) | 0;
      }
    }
    const damp = zs[z + Z_DAMPING]!;
    if (damp > 0) {
      st[o + B_VX] = fmul(st[o + B_VX]!, damp);
      st[o + B_VY] = fmul(st[o + B_VY]!, damp);
    }

    // enter triggers (first 32 zones only)
    if (idx >= MAX_TRIGGER_ZONES) continue;
    const bit = 1 << idx;
    mask |= bit;
    if (prevMask & bit) continue;
    // directional zones (ramp entrances, one-way gates): ignore balls moving the wrong way.
    // The ball still counts as inside, so it cannot re-trigger until it leaves.
    const dirX = zs[z + Z_DIR_X]!, dirY = zs[z + Z_DIR_Y]!;
    if ((dirX | dirY) !== 0 && fmul(st[o + B_VX]!, dirX) + fmul(st[o + B_VY]!, dirY) <= 0) continue;
    const player = st[o + B_LAST_PLAYER]!;
    events?.push({ type: "zoneEnter", tick, player, ball, zone: idx });
    if (zs[z + Z_SCORE]! || zs[z + Z_XP]!) award(st, L, player, zs[z + Z_SCORE]!, zs[z + Z_XP]!, tick, events);
    if (zs[z + Z_SET_LAYER]! >= 0) st[o + B_LAYER] = zs[z + Z_SET_LAYER]!;
    if (zs[z + Z_DRAIN]!) {
      st[o + B_ACTIVE] = 0;
      st[o + B_ZONES] = 0;
      events?.push({ type: "drain", tick, player, ball });
      return;
    }
  }
  st[o + B_ZONES] = mask;
}

/**
 * Magnetic rails. Inside a rail's effect strip (the segment widened by `radius`
 * on each side, square at both ends) a ball is pulled perpendicular to the
 * segment, towards its nearest point, with acceleration
 *   a = strength * (radius - d) / radius
 * where d is the distance from the ball to the segment. Outside the strip there
 * is no pull, so the ball is let go at the ends. Optional damping scales the
 * across-rail velocity while the ball is inside, so it doesn't swing across.
 */
function applyRails(st: Int32Array, t: CompiledTable, o: number): void {
  const rl = t.rails;
  if (rl.length === 0) return;
  const layerBit = 1 << st[o + B_LAYER]!;
  const bx = st[o + B_X]!, by = st[o + B_Y]!;
  for (let k = 0; k < rl.length; k += RAIL_STRIDE) {
    if (!(rl[k + 8]! & layerBit)) continue;
    const ax = rl[k]!, ay = rl[k + 1]!, ux = rl[k + 2]!, uy = rl[k + 3]!, len = rl[k + 4]!;
    const radius = rl[k + 6]!;
    // position along the rail, measured from A: outside the segment's ends the strip ends, so no pull
    const px = bx - ax, py = by - ay;
    const along = Math.trunc((px * ux + py * uy) / FX_ONE) | 0;
    if (along < 0 || along > len) continue;
    // nearest point on the segment (the tangent point)
    const cx = (ax + Math.trunc((ux * along) / FX_ONE)) | 0;
    const cy = (ay + Math.trunc((uy * along) / FX_ONE)) | 0;
    const dx = cx - bx, dy = cy - by;
    const dist = vlen(dx, dy);
    if (dist === 0 || dist >= radius) continue;
    const nx = fdiv(dx, dist), ny = fdiv(dy, dist);
    const mag = fmul(rl[k + 5]!, fdiv(radius - dist, radius));
    st[o + B_VX] = (st[o + B_VX]! + fmul(nx, mag)) | 0;
    st[o + B_VY] = (st[o + B_VY]! + fmul(ny, mag)) | 0;
    const damp = rl[k + 7]!;
    if (damp > 0) {
      // keep the along-rail component, scale the perpendicular component by `damp`
      const vx = st[o + B_VX]!, vy = st[o + B_VY]!;
      const va = (fmul(vx, ux) + fmul(vy, uy)) | 0;
      const alongX = fmul(va, ux), alongY = fmul(va, uy);
      const perpX = vx - alongX, perpY = vy - alongY;
      st[o + B_VX] = (alongX + fmul(perpX, damp)) | 0;
      st[o + B_VY] = (alongY + fmul(perpY, damp)) | 0;
    }
  }
}

/** Push the ball out along unit normal (nx,ny) by pen and reflect its velocity relative to a moving surface. Returns approach speed (<0 if approaching). */
function resolve(st: Int32Array, o: number, nx: Fx, ny: Fx, pen: Fx, svx: Fx, svy: Fx, e: Fx): Fx {
  st[o + B_X] = (st[o + B_X]! + fmul(nx, pen)) | 0;
  st[o + B_Y] = (st[o + B_Y]! + fmul(ny, pen)) | 0;
  preVx = st[o + B_VX]!; preVy = st[o + B_VY]!;
  const rvx = st[o + B_VX]! - svx, rvy = st[o + B_VY]! - svy;
  const vn = (fmul(rvx, nx) + fmul(rvy, ny)) | 0;
  if (vn < 0) {
    const j = fmul(FX_ONE + e, vn);
    st[o + B_VX] = (st[o + B_VX]! - fmul(j, nx)) | 0;
    st[o + B_VY] = (st[o + B_VY]! - fmul(j, ny)) | 0;
  }
  return vn;
}

// velocity just before the last resolve() (for hit events)
let preVx = 0, preVy = 0;
/** Report a hit if vn (closing speed, negative = approaching) was hard enough. Call right after resolve(). */
function reportHit(st: Int32Array, o: number, ball: number, kind: HitKind, index: number, vn: Fx, tick: number, events?: SimEvent[]): void {
  if (!events || vn > -MIN_HIT_IMPACT) return;
  events.push({ type: "hit", tick, ball, kind, index, impact: -vn | 0, before: vlen(preVx, preVy), after: vlen(st[o + B_VX]!, st[o + B_VY]!) });
}

// scratch for closest-point results (module-level to avoid allocation; sim is single-threaded)
let cX = 0, cY = 0;
function closestOnSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): void {
  const abx = bx - ax, aby = by - ay;
  const num = (px - ax) * abx + (py - ay) * aby;
  const den = abx * abx + aby * aby;
  if (num <= 0 || den === 0) { cX = ax; cY = ay; return; }
  if (num >= den) { cX = bx; cY = by; return; }
  const f = num / den;
  cX = (ax + Math.trunc(abx * f)) | 0;
  cY = (ay + Math.trunc(aby * f)) | 0;
}

function collideStatic(st: Int32Array, t: CompiledTable, L: Layout, o: number, b: number, tick: number, events?: SimEvent[]): void {
  const r = t.ballR;
  const e = t.restitution;
  const layerBit = 1 << st[o + B_LAYER]!;

  // walls (zero-thickness segments), filtered by the ball's layer
  const w = t.walls;
  for (let k = 0; k < w.length; k += WALL_STRIDE) {
    if (!(w[k + 5]! & layerBit)) continue;
    // one-way: a ball moving along the pass direction crosses freely
    const seg = k / WALL_STRIDE * 2;
    const pxw = t.wallPass[seg]!, pyw = t.wallPass[seg + 1]!;
    if ((pxw | pyw) !== 0 && fmul(st[o + B_VX]!, pxw) + fmul(st[o + B_VY]!, pyw) > 0) continue;
    const bx = st[o + B_X]!, by = st[o + B_Y]!;
    const ax = w[k]!, ay = w[k + 1]!, ex = w[k + 2]!, ey = w[k + 3]!;
    if (bx + r < Math.min(ax, ex) || bx - r > Math.max(ax, ex) || by + r < Math.min(ay, ey) || by - r > Math.max(ay, ey)) continue;
    closestOnSegment(bx, by, ax, ay, ex, ey);
    const vn = contact(st, o, bx - cX, by - cY, r, 0, 0, w[k + 4]!);
    if (vn !== NO_CONTACT) reportHit(st, o, b, "wall", k / WALL_STRIDE, vn, tick, events);
  }

  // posts, bumpers and flippers live on the playfield layer (0) only
  if (layerBit !== 1) return;

  // posts (static circles)
  const p = t.posts;
  for (let k = 0; k < p.length; k += POST_STRIDE) {
    const vn = contact(st, o, st[o + B_X]! - p[k]!, st[o + B_Y]! - p[k + 1]!, r + p[k + 2]!, 0, 0, e);
    if (vn !== NO_CONTACT) reportHit(st, o, b, "post", k / POST_STRIDE, vn, tick, events);
  }

  // bumpers (circles that kick and score)
  const bu = t.bumpers;
  for (let k = 0, idx = 0; k < bu.length; k += BUMPER_STRIDE, idx++) {
    const dx = st[o + B_X]! - bu[k]!, dy = st[o + B_Y]! - bu[k + 1]!;
    const reach = r + bu[k + 2]!;
    if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue;
    const d = vlen(dx, dy);
    if (d >= reach) continue;
    const nx = d === 0 ? 0 : fdiv(dx, d), ny = d === 0 ? -FX_ONE : fdiv(dy, d);
    const vn = resolve(st, o, nx, ny, reach - d, 0, 0, e);
    if (vn < 0 && st[L.bumperFlash + idx] === 0) {
      st[o + B_VX] = (st[o + B_VX]! + fmul(nx, bu[k + 3]!)) | 0;
      st[o + B_VY] = (st[o + B_VY]! + fmul(ny, bu[k + 3]!)) | 0;
      st[L.bumperFlash + idx] = BUMPER_FLASH_TICKS;
      const player = st[o + B_LAST_PLAYER]!;
      const crit = rngRange(rand(st), 100) < CRIT_PERCENT; // seed-predictable by design
      const score = crit ? bu[k + 4]! * 2 : bu[k + 4]!;
      award(st, L, player, score, bu[k + 5]!, tick, events);
      events?.push({ type: "bumper", tick, player, index: idx, score, crit });
    }
    reportHit(st, o, b, "bumper", idx, vn, tick, events);
  }

  // flippers (rotating capsules)
  const fl = t.flippers;
  for (let f = 0; f < L.flipperCount; f++) {
    const d = f * FLIPPER_STRIDE;
    const so = L.flippers + f * FLIPPER_STATE_STRIDE;
    const px = fl[d]!, py = fl[d + 1]!, len = fl[d + 2]!, fr = fl[d + 3]!;
    const ang = st[so + F_ANGLE]!;
    const tx = (px + fmul(len, fcos(ang))) | 0, ty = (py + fmul(len, fsin(ang))) | 0;
    const bx = st[o + B_X]!, by = st[o + B_Y]!;
    const reach = r + fr;
    if (bx + reach < Math.min(px, tx) || bx - reach > Math.max(px, tx) || by + reach < Math.min(py, ty) || by - reach > Math.max(py, ty)) continue;
    closestOnSegment(bx, by, px, py, tx, ty);
    // surface velocity at the contact point: omega x (c - pivot)
    const w = turnToRad(st[so + F_ANGVEL]!);
    const svx = -fmul(w, cY - py) | 0, svy = fmul(w, cX - px);
    const vn = contact(st, o, bx - cX, by - cY, reach, svx, svy, e);
    if (vn !== NO_CONTACT) {
      st[o + B_LAST_PLAYER] = fl[d + 8]!;
      reportHit(st, o, b, "flipper", f, vn, tick, events);
    }
  }
}

const NO_CONTACT = 0x7fffffff;
/** Generic circle-vs-point contact. (dx,dy) = ball centre minus closest point. Returns the closing speed (negative = was approaching), or NO_CONTACT. */
function contact(st: Int32Array, o: number, dx: number, dy: number, reach: Fx, svx: Fx, svy: Fx, e: Fx): Fx {
  if (dx > reach || dx < -reach || dy > reach || dy < -reach) return NO_CONTACT;
  const d = vlen(dx, dy);
  if (d >= reach) return NO_CONTACT;
  const nx = d === 0 ? 0 : fdiv(dx, d), ny = d === 0 ? -FX_ONE : fdiv(dy, d);
  return resolve(st, o, nx, ny, reach - d, svx, svy, e);
}

function collideBalls(st: Int32Array, t: CompiledTable, L: Layout, tick: number, events?: SimEvent[]): void {
  const reach = t.ballR * 2;
  for (let a = 0; a < L.maxBalls; a++) {
    const oa = L.balls + a * BALL_STRIDE;
    if (!st[oa + B_ACTIVE]) continue;
    for (let b = a + 1; b < L.maxBalls; b++) {
      const ob = L.balls + b * BALL_STRIDE;
      if (!st[ob + B_ACTIVE] || st[ob + B_LAYER] !== st[oa + B_LAYER]) continue;
      const dx = st[ob + B_X]! - st[oa + B_X]!, dy = st[ob + B_Y]! - st[oa + B_Y]!;
      if (dx > reach || dx < -reach || dy > reach || dy < -reach) continue;
      const d = vlen(dx, dy);
      if (d >= reach) continue;
      const nx = d === 0 ? FX_ONE : fdiv(dx, d), ny = d === 0 ? 0 : fdiv(dy, d);
      const half = (reach - d) >> 1;
      st[oa + B_X] = (st[oa + B_X]! - fmul(nx, half)) | 0; st[oa + B_Y] = (st[oa + B_Y]! - fmul(ny, half)) | 0;
      st[ob + B_X] = (st[ob + B_X]! + fmul(nx, half)) | 0; st[ob + B_Y] = (st[ob + B_Y]! + fmul(ny, half)) | 0;
      const vn = (fmul(st[ob + B_VX]! - st[oa + B_VX]!, nx) + fmul(st[ob + B_VY]! - st[oa + B_VY]!, ny)) | 0;
      if (vn < 0) {
        const preA = events ? vlen(st[oa + B_VX]!, st[oa + B_VY]!) : 0, preB = events ? vlen(st[ob + B_VX]!, st[ob + B_VY]!) : 0;
        const j = fmul(FX_ONE + BALL_BALL_RESTITUTION, vn) >> 1; // equal masses
        st[oa + B_VX] = (st[oa + B_VX]! + fmul(j, nx)) | 0; st[oa + B_VY] = (st[oa + B_VY]! + fmul(j, ny)) | 0;
        st[ob + B_VX] = (st[ob + B_VX]! - fmul(j, nx)) | 0; st[ob + B_VY] = (st[ob + B_VY]! - fmul(j, ny)) | 0;
        if (events && vn <= -MIN_HIT_IMPACT) {
          events.push({ type: "hit", tick, ball: a, kind: "ball", index: b, impact: -vn | 0, before: preA, after: vlen(st[oa + B_VX]!, st[oa + B_VY]!) });
          events.push({ type: "hit", tick, ball: b, kind: "ball", index: a, impact: -vn | 0, before: preB, after: vlen(st[ob + B_VX]!, st[ob + B_VY]!) });
        }
      }
    }
  }
}

function award(st: Int32Array, L: Layout, player: number, score: number, xp: number, tick: number, events?: SimEvent[]): void {
  const po = L.players + player * PLAYER_STRIDE;
  st[po + P_SCORE] = (st[po + P_SCORE]! + score) | 0;
  st[po + P_XP] = (st[po + P_XP]! + xp) | 0;
  while (st[po + P_XP]! >= xpForLevel(st[po + P_LEVEL]! + 1)) {
    st[po + P_LEVEL]++;
    events?.push({ type: "levelUp", tick, player, level: st[po + P_LEVEL]! });
  }
}
