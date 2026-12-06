import { Application, Container, Graphics } from "pixi.js";
import {
  type Simulation, type ZoneDef, toFloat, TURN, zoneActive, ZONE_STRIDE, STEP_RATE,
  BALL_STRIDE, B_ACTIVE, B_X, B_Y, B_VX, B_VY, B_LAYER, FLIPPER_STATE_STRIDE, F_ANGLE, H_TICK, MAX_PLAYERS,
} from "@pinball/sim";
import { Camera, type CameraMode, type TrackedBall } from "./camera.ts";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Colour a zone by what it does. */
function zoneColor(z: ZoneDef): string {
  if (z.drain) return "#ff4d4d";
  if (z.setLayer !== undefined) return "#5bd6a5";
  if (z.magnet) return z.magnet.strength >= 0 ? "#a55bd6" : "#d6a55b";
  if (z.dampingPerStep !== undefined) return "#b08d57";
  if (z.onEnter) return "#ffd43b";
  return "#3a6ea5"; // force: slope / wind
}

const LAYER_COLORS = ["#8fa3c7", "#5bd6a5", "#d65bb0", "#5bb0d6"];

/**
 * Draws a table from sim state. Reads state only: rendering can never affect
 * the simulation. Floats are fine here.
 */
export class Renderer {
  private world = new Container();
  private dynamic = new Graphics();
  private overlay = new Graphics(); // upper layers (ramps) drawn above the playfield
  camera: Camera;
  private lastDraw = performance.now();
  private tracked: TrackedBall[] = [];

  private constructor(readonly app: Application, private sim: Simulation, cameraMode?: CameraMode) {
    this.camera = Renderer.cameraFor(sim, cameraMode);
  }

  private static cameraFor(sim: Simulation, mode?: CameraMode): Camera {
    const d = sim.table.def;
    return new Camera(d.width, d.height, d.ballRadius, mode);
  }

  static async create(sim: Simulation, cameraMode?: CameraMode): Promise<Renderer> {
    const app = new Application();
    await app.init({ background: "#0b0d12", resizeTo: window, antialias: true, autoDensity: true, resolution: Math.min(devicePixelRatio, 2) });
    document.body.appendChild(app.canvas);
    const r = new Renderer(app, sim, cameraMode);
    app.stage.addChild(r.world);
    r.rebuild();
    return r;
  }

  /** Show another simulation, with a fresh camera (`cameraMode`, or auto when omitted). */
  setSim(sim: Simulation, cameraMode?: CameraMode): void {
    this.sim = sim;
    this.camera = Renderer.cameraFor(sim, cameraMode);
    this.rebuild();
  }

  private rebuild(): void {
    this.world.removeChildren();
    this.overlay = new Graphics();
    this.world.addChild(this.drawStatic(), this.dynamic, this.overlay);
    this.camera.snap();
  }

  /** Point the camera from the balls drawn this frame, then apply it. */
  private updateCamera(): void {
    const now = performance.now();
    const l = this.sim.table.def.launcher;
    this.camera.update(now - this.lastDraw, this.tracked, { x: l.x, y: l.y });
    this.lastDraw = now;
    const tf = this.camera.transform();
    this.world.scale.set(tf.scale);
    this.world.position.set(tf.x, tf.y);
  }

  private drawStatic(): Graphics {
    const d = this.sim.table.def;
    const g = new Graphics();
    g.rect(0, 0, d.width, d.height).fill("#141925");
    for (const z of d.zones) g.poly(z.points.flat(), true).stroke({ width: 1, color: zoneColor(z), alpha: 0.6 });
    for (const p of d.punchers) g.circle(p.x, p.y, p.radius).stroke({ width: 1, color: "#d65b5b", alpha: 0.4 });
    for (const w of d.walls) {
      const mask = w.layers ?? 1;
      const layer = mask & 1 ? 0 : Math.log2(mask & -mask);
      const color = LAYER_COLORS[layer % LAYER_COLORS.length]!;
      if (w.closed) g.poly(w.points.flat(), true).stroke({ width: 3, color, join: "round" });
      else g.poly(w.points.flat(), false).stroke({ width: 3, color, join: "round", cap: "round" });
    }
    for (const p of d.posts) g.circle(p.x, p.y, p.r).fill("#8fa3c7");
    return g;
  }

  /** Draw interpolated between `prev` and the current state (alpha 0..1). */
  draw(prev: Int32Array, alpha: number, inputs: number[]): void {
    const sim = this.sim, st = sim.state, L = sim.layout, d = sim.table.def, t = sim.table;
    const g = this.dynamic, over = this.overlay;
    const tick = st[H_TICK]!;
    g.clear();
    over.clear();

    const allInputs = Array.from({ length: MAX_PLAYERS }, (_, p) => inputs[p] ?? 0);
    d.zones.forEach((z, i) => {
      if (zoneActive(t, i * ZONE_STRIDE, tick, allInputs)) g.poly(z.points.flat(), true).fill({ color: zoneColor(z), alpha: 0.16 });
    });
    d.punchers.forEach((p, i) => {
      const ready = st[L.puncherCooldown + i] === 0;
      g.circle(p.x, p.y, 10).fill(ready ? "#ff6b6b" : "#5a2b2b");
    });
    d.bumpers.forEach((b, i) => {
      const flash = st[L.bumperFlash + i]! > 0;
      g.circle(b.x, b.y, b.r).fill(flash ? "#ffe066" : "#e0a526").stroke({ width: 3, color: "#fff3bf" });
    });
    d.flippers.forEach((f, i) => {
      const o = L.flippers + i * FLIPPER_STATE_STRIDE + F_ANGLE;
      const a = (lerp(prev[o]!, st[o]!, alpha) / TURN) * Math.PI * 2;
      g.moveTo(f.x, f.y).lineTo(f.x + Math.cos(a) * f.length, f.y + Math.sin(a) * f.length)
        .stroke({ width: f.radius * 2, color: "#e8ebf2", cap: "round" });
    });
    this.tracked.length = 0;
    for (let b = 0; b < L.maxBalls; b++) {
      const o = L.balls + b * BALL_STRIDE;
      if (!st[o + B_ACTIVE]) continue;
      const fresh = !prev[o + B_ACTIVE];
      const x = fresh ? toFloat(st[o + B_X]!) : lerp(toFloat(prev[o + B_X]!), toFloat(st[o + B_X]!), alpha);
      const y = fresh ? toFloat(st[o + B_Y]!) : lerp(toFloat(prev[o + B_Y]!), toFloat(st[o + B_Y]!), alpha);
      const layer = st[o + B_LAYER]!;
      const r = toFloat(t.ballR) * (layer > 0 ? 1.15 : 1); // raised balls look a bit bigger
      this.tracked.push({ x, y, vx: toFloat(st[o + B_VX]!) * STEP_RATE, vy: toFloat(st[o + B_VY]!) * STEP_RATE });
      (layer > 0 ? over : g).circle(x, y, r).fill(layer > 0 ? "#e9fff6" : "#d9dee8").stroke({ width: 2, color: layer > 0 ? LAYER_COLORS[layer % 4]! : "#ffffff" });
    }
    this.updateCamera();
  }
}
