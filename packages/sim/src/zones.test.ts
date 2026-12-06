import { describe, it, expect } from "vitest";
import { Simulation } from "./simulation.ts";
import type { TableDef, ZoneDef, WallDef, Pt } from "./table.ts";
import { pointInPolygon } from "./table.ts";
import { fx, toFloat } from "./fixed.ts";
import { B_ACTIVE, B_X, B_Y, B_VX, B_VY, B_LAYER, PLAYER_STRIDE, P_SCORE } from "./state.ts";
import { IN_SPECIAL } from "./input.ts";
import type { SimEvent } from "./step.ts";

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function table(zones: ZoneDef[], walls: WallDef[] = [], gravity = 0): TableDef {
  return {
    id: "zone-test", width: 1000, height: 1000, ballRadius: 10, gravity, maxSpeed: 20000, restitution: 1,
    maxBalls: 1, drainY: 5000, launcher: { x: 0, y: 0, speed: 0, speedJitter: 0 },
    walls, zones, posts: [], bumpers: [], flippers: [], punchers: [],
  };
}

function placeBall(sim: Simulation, x: number, y: number, vx = 0, vy = 0): number {
  const o = sim.layout.balls;
  sim.state[o + B_ACTIVE] = 1;
  sim.state[o + B_X] = fx(x); sim.state[o + B_Y] = fx(y);
  sim.state[o + B_VX] = fx(vx / 240); sim.state[o + B_VY] = fx(vy / 240);
  return o;
}
const run = (sim: Simulation, ticks: number, input = 0, events?: SimEvent[]) => { for (let i = 0; i < ticks; i++) sim.step([input], events); };

describe("zones", () => {
  it("point in polygon handles concave shapes", () => {
    // U shape
    const u: Pt[] = [[0, 0], [30, 0], [30, 100], [70, 100], [70, 0], [100, 0], [100, 130], [0, 130]];
    const v = new Int32Array(u.flatMap(([x, y]) => [fx(x), fx(y)]));
    expect(pointInPolygon(v, 0, u.length, fx(15), fx(50))).toBe(true);
    expect(pointInPolygon(v, 0, u.length, fx(50), fx(50))).toBe(false); // in the notch
    expect(pointInPolygon(v, 0, u.length, fx(50), fx(120))).toBe(true);
  });

  it("slope: constant force only while inside", () => {
    const sim = new Simulation(table([{ points: box(0, 0, 700, 1000), force: [1000, 0] }]), 1, 1);
    const o = placeBall(sim, 100, 500);
    run(sim, 60); // 1 s at 1000 mm/s^2 -> ~1000 mm/s
    expect(toFloat(sim.state[o + B_VX]!) * 240).toBeGreaterThan(950);
    expect(toFloat(sim.state[o + B_VX]!) * 240).toBeLessThan(1050);
    run(sim, 30); // leaves the zone at x=700; speed then stays constant
    const v1 = sim.state[o + B_VX]!;
    run(sim, 30);
    expect(sim.state[o + B_VX]).toBe(v1);
  });

  it("magnet pulls towards its centre, repels when negative", () => {
    for (const strength of [3000, -3000]) {
      const sim = new Simulation(table([{ points: box(300, 300, 700, 700), magnet: { x: 500, y: 500, strength, radius: 200 } }]), 1, 1);
      const o = placeBall(sim, 400, 500);
      run(sim, 10);
      const x = toFloat(sim.state[o + B_X]!);
      if (strength > 0) expect(x).toBeGreaterThan(400); else expect(x).toBeLessThan(400);
    }
  });

  it("damping slows the ball", () => {
    const sim = new Simulation(table([{ points: box(0, 0, 1000, 1000), dampingPerStep: 0.99 }]), 1, 1);
    const o = placeBall(sim, 100, 500, 1000, 0);
    run(sim, 60);
    expect(toFloat(sim.state[o + B_VX]!) * 240).toBeLessThan(150); // 0.99^240 ~ 0.09
  });

  it("button-activated zone only works while held", () => {
    const sim = new Simulation(table([{ points: box(0, 0, 1000, 1000), force: [0, -1000], active: { mode: "button", button: IN_SPECIAL, player: 0 } }]), 1, 1);
    const o = placeBall(sim, 500, 500);
    run(sim, 30);
    expect(sim.state[o + B_VY]).toBe(0);
    run(sim, 30, IN_SPECIAL);
    expect(sim.state[o + B_VY]!).toBeLessThan(0);
  });

  it("enter trigger scores once per entry; layer switch lets the ball pass a playfield wall", () => {
    const zones: ZoneDef[] = [
      { points: box(100, 400, 200, 600), onEnter: { score: 10 }, setLayer: 1 },
    ];
    const walls: WallDef[] = [{ points: [[400, 0], [400, 1000]] }]; // layer 0 only
    const sim = new Simulation(table(zones, walls), 1, 1);
    const o = placeBall(sim, 50, 500, 1000, 0);
    const events: SimEvent[] = [];
    run(sim, 60, 0, events);
    expect(sim.state[o + B_LAYER]).toBe(1);
    expect(toFloat(sim.state[o + B_X]!)).toBeGreaterThan(400); // went through the layer-0 wall
    expect(sim.state[sim.layout.players + 0 * PLAYER_STRIDE + P_SCORE]).toBe(10);
    expect(events.filter((e) => e.type === "zoneEnter")).toHaveLength(1);
  });

  it("a layer-0 ball bounces off the same wall", () => {
    const sim = new Simulation(table([], [{ points: [[400, 0], [400, 1000]] }]), 1, 1);
    const o = placeBall(sim, 50, 500, 1000, 0);
    run(sim, 60);
    expect(toFloat(sim.state[o + B_X]!)).toBeLessThan(400);
  });

  it("directional zones only trigger for balls moving the right way", () => {
    for (const [vx, expected] of [[1000, 1], [-1000, 0]] as const) {
      const zone: ZoneDef = { points: box(400, 400, 600, 600), setLayer: 1, enterDir: [1, 0] };
      const sim = new Simulation(table([zone]), 1, 1);
      const o = placeBall(sim, vx > 0 ? 300 : 700, 500, vx, 0);
      run(sim, 20);
      expect(sim.state[o + B_LAYER]).toBe(expected);
    }
  });

  it("drain zone removes the ball", () => {
    const sim = new Simulation(table([{ points: box(300, 0, 400, 1000), drain: true }]), 1, 1);
    const o = placeBall(sim, 50, 500, 1000, 0);
    run(sim, 30);
    expect(sim.state[o + B_ACTIVE]).toBe(0);
  });
});
