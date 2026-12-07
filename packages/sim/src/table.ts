/**
 * Table definitions: the BAKED, engine-facing format.
 *
 * A TableDef is plain JSON-able data: shapes are already flattened into
 * point lists (millimetres), rates are already per physics step. Author tables
 * with @pinball/tablekit (code + SVG), bake them to JSON, and ship the JSON.
 * compileTable() only rounds numbers to fixed point and divides, which is
 * deterministic, so every peer gets the same compiled table and table hash.
 *
 * Coordinates: x right, y DOWN (towards the drain), origin top-left.
 */
import { fx, deg, type Fx } from "./fixed.ts";
import { hashInts } from "./hash.ts";

export const TICK_RATE = 60; // network / input ticks per second
export const SUBSTEPS = 4; // physics steps per tick (240 Hz)
export const STEP_RATE = TICK_RATE * SUBSTEPS;
export const DEFAULT_OVERSPEED_HALF_LIFE_MS = 50;
export const DEFAULT_HARD_MAX_FACTOR = 4;

/** mm/s -> mm per physics step, fixed. */
export function speed(mmPerSec: number): Fx {
  return fx(mmPerSec / STEP_RATE);
}
/** mm/s^2 -> mm per step^2, fixed. */
export function accel(mmPerSec2: number): Fx {
  return fx(mmPerSec2 / (STEP_RATE * STEP_RATE));
}
/** degrees/s -> turn units per physics step. */
export function angSpeed(degPerSec: number): number {
  return deg(degPerSec / STEP_RATE);
}

export type Pt = [number, number];

/** When a zone (or other device) is active. */
export type Activation =
  | { mode: "always" }
  /** periodic: on for `on` ticks, then off for `off` ticks, shifted by `phase` ticks */
  | { mode: "duty"; on: number; off: number; phase?: number }
  /** while a player holds a button */
  | { mode: "button"; button: number; player: number };

export interface WallDef {
  id?: string;
  points: Pt[];
  closed?: boolean;
  /** overrides the table restitution */
  restitution?: number;
  /** bitmask of ball layers this wall collides with (default 1 = playfield layer 0) */
  layers?: number;
  /**
   * One-way wall: balls may cross it only while moving along this vector (dot product > 0).
   * Crossing against it bounces, like a normal wall. Omit for a two-sided wall.
   */
  oneWay?: Pt;
}

/**
 * Magnetic rail: a straight segment with an effect area around it. The area is
 * a strip `radius` wide on each side of the segment, ending square at A and B.
 * Inside it, a ball is pulled towards the nearest point on the segment (the
 * tangent point), with strength falling linearly from `strength` on the line to
 * 0 at `radius`. Outside the strip, the rail does nothing, so the ball is let go
 * as it leaves either end.
 */
export interface RailDef {
  id?: string;
  a: Pt;
  b: Pt;
  /** peak pull on the line (mm/s^2); positive attracts, negative repels */
  strength: number;
  /** half-width of the effect area (mm), also the distance at which the pull reaches 0 */
  radius: number;
  /** fraction of the velocity perpendicular to the rail kept per physics step while the ball is in the area (e.g. 0.9). Stops the ball swinging across the line. */
  dampingPerStep?: number;
  /** ball layers this rail acts on (default: all) */
  layers?: number;
}

export interface ZoneDef {
  id?: string;
  /** closed polygon */
  points: Pt[];
  active?: Activation;
  /** constant acceleration inside the zone (mm/s^2): slopes, wind, conveyors */
  force?: Pt;
  /** pull towards (x,y): positive strength attracts, negative repels; linear falloff to 0 at radius (mm/s^2, mm) */
  magnet?: { x: number; y: number; strength: number; radius: number };
  /** fraction of velocity kept per physics step (baked from friendlier units by tablekit), e.g. 0.995 */
  dampingPerStep?: number;
  /** on entering: move the ball to this layer (ramps / upper playfields) */
  setLayer?: number;
  /** on entering: remove the ball */
  drain?: boolean;
  /** on entering: award to the player who last touched the ball */
  onEnter?: { score?: number; xp?: number };
  /** only affects balls on these layers (default: all) */
  layers?: number;
  /** enter-triggers fire only for balls moving along this direction (any length; dot product > 0) */
  enterDir?: Pt;
}

export interface TableDef {
  id: string;
  width: number;
  height: number;
  ballRadius: number;
  /** Effective gravity along the playfield (mm/s^2). Real tables: ~1100. */
  gravity: number;
  /**
   * Soft ball speed cap (mm/s). Above it, an overspeed drag removes a fixed
   * fraction of the excess every physics step, so the excess decays
   * exponentially back to the cap; below it, no drag applies.
   */
  maxSpeed: number;
  /** Time (ms) for speed above maxSpeed to halve. Default 50. */
  overspeedHalfLifeMs?: number;
  /** Absolute ceiling (mm/s) clamped instantly, as a tunnelling guard. Default 4 x maxSpeed. */
  hardMaxSpeed?: number;
  /** Default wall restitution 0..1. */
  restitution: number;
  maxBalls: number;
  /** Fallback drain line (balls below it are removed). */
  drainY: number;
  launcher: { x: number; y: number; speed: number; speedJitter: number };
  walls: WallDef[];
  zones: ZoneDef[];
  /** magnetic rails (see RailDef). Optional: omitted or empty means none. */
  rails?: RailDef[];
  posts: { x: number; y: number; r: number }[];
  bumpers: { x: number; y: number; r: number; kick: number; score: number; xp: number }[];
  flippers: {
    x: number; y: number; length: number; radius: number;
    restDeg: number; activeDeg: number; degPerSec: number;
    button: number; player: number;
  }[];
  /** Puncher: on button press, kicks every ball within radius by a fixed authored impulse. */
  punchers: { x: number; y: number; radius: number; impulseX: number; impulseY: number; cooldownTicks: number; button: number; player: number }[];
}

// ----------------------------------------------------------------- compiled

export interface CompiledTable {
  def: TableDef;
  hash: string;
  ballR: Fx;
  gravity: Fx;
  maxSpeed: Fx;
  /** fraction of the excess over maxSpeed kept each physics step */
  overspeedKeep: Fx;
  hardMaxSpeed: Fx;
  restitution: Fx;
  maxBalls: number;
  drainY: Fx;
  width: Fx;
  launcher: { x: Fx; y: Fx; speed: Fx; jitter: Fx };
  walls: Int32Array; // segments, stride WALL_STRIDE
  wallPass: Int32Array; // per segment: one-way pass direction (Fx x, y); 0,0 = two-sided
  posts: Int32Array;
  bumpers: Int32Array;
  flippers: Int32Array;
  zones: Int32Array; // stride ZONE_STRIDE
  zoneVerts: Int32Array; // x,y pairs referenced by zones
  punchers: Int32Array;
  rails: Int32Array; // stride RAIL_STRIDE
}

export const WALL_STRIDE = 6; // ax ay bx by restitution layerMask
export const POST_STRIDE = 3;
export const BUMPER_STRIDE = 6;
export const FLIPPER_STRIDE = 9;
export const PUNCHER_STRIDE = 8;
export const RAIL_STRIDE = 9; // ax ay ux uy len strength radius damping layers

// zone record
export const Z_VSTART = 0, Z_VCOUNT = 1, Z_MINX = 2, Z_MINY = 3, Z_MAXX = 4, Z_MAXY = 5;
export const Z_FX = 6, Z_FY = 7;
export const Z_MAG_X = 8, Z_MAG_Y = 9, Z_MAG_STRENGTH = 10, Z_MAG_RADIUS = 11;
export const Z_DAMPING = 12; // Q16.16 velocity factor per step, 0 = none
export const Z_ACT_MODE = 13, Z_ACT_A = 14, Z_ACT_B = 15, Z_ACT_C = 16;
export const Z_SET_LAYER = 17; // -1 = none
export const Z_DRAIN = 18;
export const Z_SCORE = 19, Z_XP = 20;
export const Z_LAYERS = 21;
export const Z_DIR_X = 22, Z_DIR_Y = 23; // 0,0 = any direction
export const ZONE_STRIDE = 24;

export const ACT_ALWAYS = 0, ACT_DUTY = 1, ACT_BUTTON = 2;

/** Zones with enter-triggers must be among the first 32 (membership is a 32-bit mask per ball). */
export const MAX_TRIGGER_ZONES = 32;

export function hasTrigger(z: ZoneDef): boolean {
  return z.setLayer !== undefined || !!z.drain || !!z.onEnter;
}

export function compileTable(def: TableDef): CompiledTable {
  const restitution = fx(def.restitution);

  const walls: number[] = [];
  const wallPass: number[] = [];
  for (const w of def.walls) {
    const pts = w.points;
    const e = w.restitution === undefined ? restitution : fx(w.restitution);
    const layers = w.layers ?? 1;
    const n = w.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      walls.push(fx(a[0]), fx(a[1]), fx(b[0]), fx(b[1]), e, layers);
      wallPass.push(w.oneWay ? fx(w.oneWay[0]) : 0, w.oneWay ? fx(w.oneWay[1]) : 0);
    }
  }

  const zones: number[] = [];
  const verts: number[] = [];
  def.zones.forEach((z, idx) => {
    if (hasTrigger(z) && idx >= MAX_TRIGGER_ZONES) {
      throw new Error(`zone ${z.id ?? idx}: zones with enter triggers must be among the first ${MAX_TRIGGER_ZONES}`);
    }
    if (z.points.length < 3) throw new Error(`zone ${z.id ?? idx}: needs at least 3 points`);
    const start = verts.length / 2;
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const [x, y] of z.points) {
      const X = fx(x), Y = fx(y);
      verts.push(X, Y);
      minx = Math.min(minx, X); miny = Math.min(miny, Y); maxx = Math.max(maxx, X); maxy = Math.max(maxy, Y);
    }
    const a = z.active ?? { mode: "always" };
    const act =
      a.mode === "duty" ? [ACT_DUTY, a.on | 0, a.off | 0, (a.phase ?? 0) | 0]
      : a.mode === "button" ? [ACT_BUTTON, a.button | 0, a.player | 0, 0]
      : [ACT_ALWAYS, 0, 0, 0];
    zones.push(
      start, z.points.length, minx, miny, maxx, maxy,
      z.force ? accel(z.force[0]) : 0, z.force ? accel(z.force[1]) : 0,
      z.magnet ? fx(z.magnet.x) : 0, z.magnet ? fx(z.magnet.y) : 0, z.magnet ? accel(z.magnet.strength) : 0, z.magnet ? fx(z.magnet.radius) : 0,
      z.dampingPerStep === undefined ? 0 : fx(z.dampingPerStep),
      ...act,
      z.setLayer === undefined ? -1 : z.setLayer | 0,
      z.drain ? 1 : 0,
      (z.onEnter?.score ?? 0) | 0, (z.onEnter?.xp ?? 0) | 0,
      z.layers ?? -1,
      z.enterDir ? fx(z.enterDir[0]) : 0, z.enterDir ? fx(z.enterDir[1]) : 0,
    );
  });

  const rails: number[] = [];
  for (const r of def.rails ?? []) {
    const [ax, ay] = r.a, [bx, by] = r.b;
    const len = Math.hypot(bx - ax, by - ay);
    if (!(len > 0)) throw new Error(`rail ${r.id ?? "?"}: needs two distinct points`);
    if (!(r.radius > 0)) throw new Error(`rail ${r.id ?? "?"}: radius must be positive`);
    rails.push(
      fx(ax), fx(ay), fx((bx - ax) / len), fx((by - ay) / len), fx(len),
      accel(r.strength), fx(r.radius),
      r.dampingPerStep === undefined ? 0 : fx(r.dampingPerStep),
      r.layers ?? -1,
    );
  }

  const posts = def.posts.flatMap((p) => [fx(p.x), fx(p.y), fx(p.r)]);
  const bumpers = def.bumpers.flatMap((b) => [fx(b.x), fx(b.y), fx(b.r), speed(b.kick), b.score | 0, b.xp | 0]);
  const flippers = def.flippers.flatMap((f) => [
    fx(f.x), fx(f.y), fx(f.length), fx(f.radius), deg(f.restDeg), deg(f.activeDeg), angSpeed(f.degPerSec), f.button | 0, f.player | 0,
  ]);
  const punchers = def.punchers.flatMap((p) => [fx(p.x), fx(p.y), fx(p.radius), speed(p.impulseX), speed(p.impulseY), p.cooldownTicks | 0, p.button | 0, p.player | 0]);

  const scalars = [
    fx(def.ballRadius), accel(def.gravity), speed(def.maxSpeed), restitution, def.maxBalls | 0, fx(def.drainY), fx(def.width),
    fx(def.launcher.x), fx(def.launcher.y), speed(def.launcher.speed), speed(def.launcher.speedJitter),
    fx(Math.pow(0.5, 1000 / ((def.overspeedHalfLifeMs ?? DEFAULT_OVERSPEED_HALF_LIFE_MS) * STEP_RATE))),
    speed(def.hardMaxSpeed ?? def.maxSpeed * DEFAULT_HARD_MAX_FACTOR),
  ];
  // rails and one-way directions are hashed only when present, so tables without them keep their hash
  const anyOneWay = def.walls.some((w) => w.oneWay !== undefined);
  const hash = hashInts([
    ...scalars, -1, ...walls, -2, ...posts, -3, ...bumpers, -4, ...flippers, -5, ...zones, -6, ...verts, -7, ...punchers,
    ...(rails.length ? [-8, ...rails] : []),
    ...(anyOneWay ? [-9, ...wallPass] : []),
  ]);

  return {
    def, hash,
    ballR: scalars[0]!, gravity: scalars[1]!, maxSpeed: scalars[2]!, restitution, maxBalls: scalars[4]!,
    drainY: scalars[5]!, width: scalars[6]!,
    launcher: { x: scalars[7]!, y: scalars[8]!, speed: scalars[9]!, jitter: scalars[10]! },
    overspeedKeep: scalars[11]!, hardMaxSpeed: scalars[12]!,
    walls: new Int32Array(walls), wallPass: new Int32Array(wallPass), posts: new Int32Array(posts), bumpers: new Int32Array(bumpers),
    flippers: new Int32Array(flippers), zones: new Int32Array(zones), zoneVerts: new Int32Array(verts),
    punchers: new Int32Array(punchers), rails: new Int32Array(rails),
  };
}

/** Is a periodic device active on this tick? off <= 0 means always on. */
export function dutyOn(tick: number, on: number, off: number, phase = 0): boolean {
  if (off <= 0) return true;
  const period = on + off;
  return ((((tick + phase) % period) + period) % period) < on;
}

/** Point-in-polygon (even-odd), exact integer-valued arithmetic, deterministic. */
export function pointInPolygon(verts: Int32Array, start: number, count: number, px: number, py: number): boolean {
  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const ax = verts[(start + i) * 2]!, ay = verts[(start + i) * 2 + 1]!;
    const bx = verts[(start + j) * 2]!, by = verts[(start + j) * 2 + 1]!;
    if ((ay > py) !== (by > py)) {
      const c = (bx - ax) * (py - ay) - (px - ax) * (by - ay);
      if (by > ay ? c > 0 : c < 0) inside = !inside;
    }
  }
  return inside;
}
