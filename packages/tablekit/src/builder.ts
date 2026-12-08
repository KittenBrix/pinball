/**
 * TableBuilder: author tables in code, with shapes from code or SVG.
 *
 *   const svg = parseSvg(readFileSync("my-table.svg", "utf8"));
 *   const t = new TableBuilder({ id: "my-table", width: 600, height: 1000 }).useSvg(svg)
 *     .walls("outer")                                  // svg id
 *     .zone("left-slope", { slope: { angleDeg: 90, strength: 600 } })
 *     .zone(Shape.circle(300, 200, 80), { magnet: { strength: 3000 }, when: { button: "special" } })
 *     .flipper("flipper-left")                         // an svg <line>: pivot -> tip
 *   const def = t.build();                             // plain TableDef, ready to bake
 *
 * Units: millimetres, seconds, degrees (0 = right, 90 = down towards the drain).
 * build() converts everything into the engine's per-step format.
 */
import {
  type TableDef, type ZoneDef, type WallDef, type RailDef, type Activation,
  STEP_RATE, TICK_RATE, IN_LEFT, IN_RIGHT, IN_LAUNCH, IN_SPECIAL, MAX_TRIGGER_ZONES,
} from "@pinball/sim";
import type { Pt } from "./geom.ts";
import { Shape } from "./shape.ts";
import type { SvgDoc } from "./svg.ts";

export type ButtonName = "left" | "right" | "launch" | "special";
const BUTTONS: Record<ButtonName, number> = { left: IN_LEFT, right: IN_RIGHT, launch: IN_LAUNCH, special: IN_SPECIAL };

/** When something is active: always, a timed cycle (seconds), or while a player holds a button. */
export type When =
  | "always"
  | { on: number; off: number; phase?: number }
  | { button: ButtonName | number; player?: number };

export type ShapeRef = Shape | Pt[] | string;

export interface TableOptions {
  id: string;
  width: number;
  height: number;
  ballRadius?: number;
  /** effective gravity down the playfield, mm/s^2 (real tables ~1100) */
  gravity?: number;
  /** soft speed cap, mm/s (see TableDef.maxSpeed) */
  maxSpeed?: number;
  /** ms for speed above maxSpeed to halve (default 50) */
  overspeedHalfLifeMs?: number;
  /** instant clamp, mm/s (default 4 x maxSpeed) */
  hardMaxSpeed?: number;
  restitution?: number;
  maxBalls?: number;
  /** balls below this line are removed (default: table height) */
  drainY?: number;
}

export interface WallOptions {
  id?: string;
  restitution?: number;
  /** ball layers this wall collides with (default [0]) */
  layers?: number[];
  /** force open/closed instead of what the shape says */
  closed?: boolean;
  /** one-way: balls may cross only while moving along this vector (see WallDef.oneWay) */
  oneWay?: Pt;
}

export interface ZoneOptions {
  id?: string;
  when?: When;
  /** constant acceleration (mm/s^2) */
  force?: Pt;
  /** constant acceleration along a direction: slopes, wind, conveyors */
  slope?: { angleDeg: number; strength: number };
  /** positive strength attracts, negative repels; radius/center default to the shape's */
  magnet?: { strength: number; radius?: number; center?: Pt };
  /** 0..1: fraction of the ball's speed lost per second while inside (sand, mud, brakes) */
  friction?: number;
  /** on entering: move the ball to this layer (ramps, upper playfields) */
  setLayer?: number;
  /** on entering: remove the ball */
  drain?: boolean;
  /** on entering: award to the player who last touched the ball */
  onEnter?: { score?: number; xp?: number };
  /** only affects balls on these layers (default: all) */
  layers?: number[];
  /** enter-triggers fire only for balls moving this way: degrees (0 = right, -90 = up) */
  enterDirDeg?: number;
}

export interface FlipperOptions {
  /** degrees the flipper rotates when pressed; default -55 for left flippers, +55 for right */
  swingDeg?: number;
  /** rotation speed, degrees/second (default 1800) */
  speed?: number;
  radius?: number;
  button?: ButtonName | number;
  player?: number;
}

const mask = (layers: number[] | undefined, dflt: number | undefined) =>
  layers === undefined ? dflt : layers.reduce((m, l) => m | (1 << l), 0);

const unit = (deg: number): Pt => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];

const buttonBits = (b: ButtonName | number) => (typeof b === "number" ? b : BUTTONS[b]);

/** Seconds to ticks. */
export const ticks = (seconds: number) => Math.round(seconds * TICK_RATE);

export function activation(when: When | undefined): Activation | undefined {
  if (when === undefined || when === "always") return undefined;
  if ("button" in when) return { mode: "button", button: buttonBits(when.button), player: when.player ?? 0 };
  return { mode: "duty", on: ticks(when.on), off: ticks(when.off), phase: ticks(when.phase ?? 0) };
}

export class TableBuilder {
  private svg?: SvgDoc;
  private walls_: WallDef[] = [];
  private zones_: ZoneDef[] = [];
  private rails_: RailDef[] = [];
  private posts_: TableDef["posts"] = [];
  private bumpers_: TableDef["bumpers"] = [];
  private flippers_: TableDef["flippers"] = [];
  private punchers_: TableDef["punchers"] = [];
  private launcher_?: TableDef["launcher"];

  constructor(readonly opts: TableOptions) {}

  /** Make SVG ids usable wherever a shape is expected. */
  useSvg(doc: SvgDoc): this {
    this.svg = doc;
    if (doc.width && doc.height && (Math.abs(doc.width - this.opts.width) > 1e-6 || Math.abs(doc.height - this.opts.height) > 1e-6)) {
      throw new Error(`svg is ${doc.width}x${doc.height} but table is ${this.opts.width}x${this.opts.height}: set the svg viewBox to "0 0 ${this.opts.width} ${this.opts.height}"`);
    }
    return this;
  }

  shape(ref: ShapeRef): Shape {
    if (ref instanceof Shape) return ref;
    if (typeof ref === "string") {
      if (!this.svg) throw new Error(`shape "${ref}": call useSvg() first`);
      return this.svg.get(ref);
    }
    return Shape.polygon(ref);
  }

  // ---------------------------------------------------------------- walls
  /** Every subpath of the shape becomes a wall (polyline, or polygon if closed). */
  walls(ref: ShapeRef, o: WallOptions = {}): this {
    const s = this.shape(ref);
    s.subpaths.forEach((sp, i) => {
      this.walls_.push({
        id: o.id ?? (s.meta.id ? (s.subpaths.length > 1 ? `${s.meta.id}#${i}` : s.meta.id) : undefined),
        points: sp.points,
        closed: o.closed ?? sp.closed,
        restitution: o.restitution,
        layers: mask(o.layers, undefined),
        oneWay: o.oneWay,
      });
    });
    return this;
  }

  // ---------------------------------------------------------------- rails
  /**
   * Magnetic rail along a straight segment (see RailDef). `radius` is the half-width
   * of the effect area in mm; `dampingPerStep` is the fraction of across-rail speed
   * kept per physics step (default 0.9, which stops the ball swinging across the line).
   */
  rail(a: Pt, b: Pt, o: { strength: number; radius: number; dampingPerStep?: number; layers?: number[]; id?: string }): this {
    this.rails_.push({
      id: o.id, a, b, strength: o.strength, radius: o.radius,
      dampingPerStep: o.dampingPerStep ?? 0.9, layers: mask(o.layers, undefined),
    });
    return this;
  }

  // ---------------------------------------------------------------- zones
  zone(ref: ShapeRef, o: ZoneOptions): this {
    const s = this.shape(ref);
    let force: Pt | undefined = o.force ? [o.force[0], o.force[1]] : undefined;
    if (o.slope) {
      const a = (o.slope.angleDeg * Math.PI) / 180;
      force = [(force?.[0] ?? 0) + Math.cos(a) * o.slope.strength, (force?.[1] ?? 0) + Math.sin(a) * o.slope.strength];
    }
    let magnet: ZoneDef["magnet"];
    if (o.magnet) {
      const [x, y] = o.magnet.center ?? s.center();
      magnet = { x, y, strength: o.magnet.strength, radius: o.magnet.radius ?? s.radius() };
    }
    let dampingPerStep: number | undefined;
    if (o.friction !== undefined) {
      if (o.friction < 0 || o.friction >= 1) throw new Error("friction must be in [0, 1)");
      dampingPerStep = Math.pow(1 - o.friction, 1 / STEP_RATE); // authoring-time only; baked as a constant
    }
    s.subpaths.forEach((sp, i) => {
      if (sp.points.length < 3) throw new Error(`zone ${o.id ?? s.meta.id ?? ""}: subpath ${i} has fewer than 3 points`);
      this.zones_.push({
        id: o.id ?? s.meta.id,
        points: sp.points,
        active: activation(o.when),
        force, magnet, dampingPerStep,
        setLayer: o.setLayer, drain: o.drain || undefined, onEnter: o.onEnter,
        layers: mask(o.layers, undefined),
        enterDir: o.enterDirDeg === undefined ? undefined : unit(o.enterDirDeg),
      });
    });
    return this;
  }

  /** Shorthand: slope / wind / conveyor. */
  slope(ref: ShapeRef, angleDeg: number, strength: number, o: Omit<ZoneOptions, "slope"> = {}): this {
    return this.zone(ref, { ...o, slope: { angleDeg, strength } });
  }
  /** Shorthand: magnet (positive attracts). */
  magnet(ref: ShapeRef, strength: number, o: Omit<ZoneOptions, "magnet"> = {}): this {
    return this.zone(ref, { ...o, magnet: { strength } });
  }
  drain(ref: ShapeRef): this {
    return this.zone(ref, { drain: true });
  }
  /**
   * A ramp: entering `entry` lifts the ball to `layer`, entering `exit` drops it back to 0.
   * `rails` are walls that only exist on that layer. Add a slope zone on the ramp for "uphill".
   */
  ramp(o: {
    entry: ShapeRef; exit: ShapeRef; rails: ShapeRef[]; layer?: number;
    /** direction a ball must be moving to get onto the ramp (default: against `uphill`, else up) */
    entryDirDeg?: number;
    uphill?: { angleDeg: number; strength: number; area: ShapeRef };
  }): this {
    const layer = o.layer ?? 1;
    const entryDirDeg = o.entryDirDeg ?? (o.uphill ? o.uphill.angleDeg + 180 : -90);
    this.zone(o.entry, { setLayer: layer, layers: [0], enterDirDeg: entryDirDeg });
    this.zone(o.exit, { setLayer: 0, layers: [layer] });
    for (const r of o.rails) this.walls(r, { layers: [layer] });
    if (o.uphill) this.zone(o.uphill.area, { slope: o.uphill, layers: [layer] });
    return this;
  }

  // -------------------------------------------------------------- devices
  /** From a circle shape (or explicit x,y,r). */
  bumper(ref: ShapeRef | { x: number; y: number; r: number }, o: { kick?: number; score?: number; xp?: number } = {}): this {
    const c = this.circleOf(ref);
    this.bumpers_.push({ x: c.x, y: c.y, r: c.r, kick: o.kick ?? 900, score: o.score ?? 100, xp: o.xp ?? 10 });
    return this;
  }
  post(ref: ShapeRef | { x: number; y: number; r: number }): this {
    const c = this.circleOf(ref);
    this.posts_.push({ x: c.x, y: c.y, r: c.r });
    return this;
  }
  /** From a line shape: first point = pivot, second = tip at rest. */
  flipper(ref: ShapeRef | [Pt, Pt], o: FlipperOptions = {}): this {
    let a: Pt, b: Pt;
    if (Array.isArray(ref) && ref.length === 2 && Array.isArray(ref[0])) [a, b] = ref as [Pt, Pt];
    else {
      const s = this.shape(ref as ShapeRef);
      [a, b] = s.meta.line ?? [s.points[0]!, s.points[s.points.length - 1]!];
    }
    const isLeft = b[0] >= a[0];
    const restDeg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    const swing = o.swingDeg ?? (isLeft ? -55 : 55);
    this.flippers_.push({
      x: a[0], y: a[1], length: Math.hypot(b[0] - a[0], b[1] - a[1]), radius: o.radius ?? 9,
      restDeg, activeDeg: restDeg + swing, degPerSec: o.speed ?? 1800,
      button: buttonBits(o.button ?? (isLeft ? "left" : "right")), player: o.player ?? 0,
    });
    return this;
  }
  /** Kicks every ball within the circle by a fixed impulse (mm/s) on button press. */
  puncher(ref: ShapeRef | { x: number; y: number; r: number }, o: { impulse: Pt; cooldown?: number; button?: ButtonName | number; player?: number }): this {
    const c = this.circleOf(ref);
    this.punchers_.push({
      x: c.x, y: c.y, radius: c.r, impulseX: o.impulse[0], impulseY: o.impulse[1],
      cooldownTicks: ticks(o.cooldown ?? 1.5), button: buttonBits(o.button ?? "special"), player: o.player ?? 0,
    });
    return this;
  }
  launcher(x: number, y: number, speed = 3600, jitter = 150): this {
    this.launcher_ = { x, y, speed, speedJitter: jitter };
    return this;
  }

  private circleOf(ref: ShapeRef | { x: number; y: number; r: number }): { x: number; y: number; r: number } {
    if (typeof ref === "object" && !Array.isArray(ref) && !(ref instanceof Shape)) return ref;
    const s = this.shape(ref);
    const [x, y] = s.center();
    return { x, y, r: s.radius() };
  }

  // ---------------------------------------------------------------- build
  build(): TableDef {
    if (!this.launcher_) throw new Error(`table ${this.opts.id}: no launcher`);
    // zones with enter-triggers must come first (the engine tracks membership in a 32-bit mask)
    const trig = (z: ZoneDef) => z.setLayer !== undefined || !!z.drain || !!z.onEnter;
    const zones = [...this.zones_.filter(trig), ...this.zones_.filter((z) => !trig(z))];
    if (this.zones_.filter(trig).length > MAX_TRIGGER_ZONES) throw new Error(`more than ${MAX_TRIGGER_ZONES} trigger zones`);
    const o = this.opts;
    return roundDef({
      id: o.id, width: o.width, height: o.height,
      ballRadius: o.ballRadius ?? 13.5, gravity: o.gravity ?? 1100, maxSpeed: o.maxSpeed ?? 5000,
      overspeedHalfLifeMs: o.overspeedHalfLifeMs, hardMaxSpeed: o.hardMaxSpeed,
      restitution: o.restitution ?? 0.55, maxBalls: o.maxBalls ?? 3, drainY: o.drainY ?? o.height,
      launcher: this.launcher_,
      walls: this.walls_, zones, rails: this.rails_.length ? this.rails_ : undefined, posts: this.posts_, bumpers: this.bumpers_,
      flippers: this.flippers_, punchers: this.punchers_,
    });
  }
}

/** Round every number to 1e-6 (keeps baked JSON short and stable) and drop undefined fields. */
export function roundDef<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "number" && !Number.isInteger(x) ? Math.round(x * 1e6) / 1e6 : x)));
}
