import { describe, it, expect } from "vitest";
import { Simulation } from "./simulation.ts";
import type { TableDef, RailDef, Pt } from "./table.ts";
import { compileTable } from "./table.ts";
import { fx, toFloat } from "./fixed.ts";
import { B_ACTIVE, B_X, B_Y, B_VX, B_VY, B_LAYER } from "./state.ts";

function table(rails: RailDef[]): TableDef {
  return {
    id: "rail-test", width: 1000, height: 1000, ballRadius: 10, gravity: 0, maxSpeed: 20000, restitution: 1,
    maxBalls: 1, drainY: 5000, launcher: { x: 0, y: 0, speed: 0, speedJitter: 0 },
    walls: [], zones: [], posts: [], bumpers: [], flippers: [], punchers: [], rails,
  };
}

function placeBall(sim: Simulation, x: number, y: number, vx = 0, vy = 0, layer = 0): number {
  const o = sim.layout.balls;
  sim.state[o + B_ACTIVE] = 1;
  sim.state[o + B_X] = fx(x); sim.state[o + B_Y] = fx(y);
  sim.state[o + B_VX] = fx(vx / 240); sim.state[o + B_VY] = fx(vy / 240);
  sim.state[o + B_LAYER] = layer;
  return o;
}
const run = (sim: Simulation, ticks: number) => { for (let i = 0; i < ticks; i++) sim.step([0]); };
const px = (sim: Simulation, o: number) => toFloat(sim.state[o + B_X]!);
const py = (sim: Simulation, o: number) => toFloat(sim.state[o + B_Y]!);
const vyMm = (sim: Simulation, o: number) => toFloat(sim.state[o + B_VY]!) * 240;

// damping keeps the ball from swinging across the line (without it the pull overshoots and oscillates)
const rail: RailDef = { a: [100, 500], b: [500, 500], strength: 2000, radius: 60, dampingPerStep: 0.9 };

describe("magnetic rails", () => {
  it("pulls a ball that is beside the rail onto the line", () => {
    const sim = new Simulation(table([rail]), 1, 1);
    const o = placeBall(sim, 250, 520, 150, 0); // 20 mm below the line, moving slowly along it
    run(sim, 60); // 1 s: 150 mm along the rail
    expect(Math.abs(py(sim, o) - 500)).toBeLessThan(3);
    expect(px(sim, o)).toBeGreaterThan(250); // still moving along the rail
  });

  it("does not pull along the rail, only across it", () => {
    const sim = new Simulation(table([rail]), 1, 1);
    const o = placeBall(sim, 300, 500, 600, 0); // exactly on the line
    run(sim, 1);
    expect(toFloat(sim.state[o + B_VX]!) * 240).toBeCloseTo(600, 0);
    expect(sim.state[o + B_VY]).toBe(0);
  });

  it("lets go beyond the ends: no pull outside the segment", () => {
    const sim = new Simulation(table([rail]), 1, 1);
    const o = placeBall(sim, 540, 520, 0, 0); // past the end at x=500
    run(sim, 1);
    expect(sim.state[o + B_VY]).toBe(0);
  });

  it("pulls at full strength near the ends (no end fade)", () => {
    const mid = new Simulation(table([rail]), 1, 1);
    const om = placeBall(mid, 300, 520, 0, 0);
    run(mid, 1);
    const end = new Simulation(table([rail]), 1, 1);
    const oe = placeBall(end, 495, 520, 0, 0);
    run(end, 1);
    expect(vyMm(end, oe)).toBeCloseTo(vyMm(mid, om), 3);
    expect(vyMm(mid, om)).toBeLessThan(0); // pulled up towards y=500
  });

  it("ignores balls farther than its radius", () => {
    const sim = new Simulation(table([rail]), 1, 1);
    const o = placeBall(sim, 300, 580, 0, 0); // 80 mm away, radius 60
    run(sim, 1);
    expect(sim.state[o + B_VY]).toBe(0);
  });

  it("respects the layer mask", () => {
    const sim = new Simulation(table([{ ...rail, layers: 2 }]), 1, 1); // layer 1 only
    const o = placeBall(sim, 300, 520, 0, 0, 0);
    run(sim, 1);
    expect(sim.state[o + B_VY]).toBe(0);
    const o2 = placeBall(sim, 300, 520, 0, 0, 1);
    run(sim, 1);
    expect(sim.state[o2 + B_VY]).not.toBe(0);
  });

  it("is deterministic", () => {
    const run1 = () => {
      const sim = new Simulation(table([rail]), 3, 1);
      placeBall(sim, 250, 530, 500, -200);
      run(sim, 200);
      return sim.hash();
    };
    expect(run1()).toBe(run1());
  });

  it("keeps the hash of tables without rails, and changes it when rails are added", () => {
    const base = compileTable({ ...table([]), rails: undefined });
    const empty = compileTable({ ...table([]), rails: [] });
    const withRail = compileTable(table([rail]));
    expect(empty.hash).toBe(base.hash);
    expect(withRail.hash).not.toBe(base.hash);
  });

  it("rejects degenerate rails", () => {
    const zero: Pt[] = [[10, 10], [10, 10]];
    expect(() => compileTable(table([{ ...rail, a: zero[0]!, b: zero[1]! }]))).toThrow();
    expect(() => compileTable(table([{ ...rail, radius: 0 }]))).toThrow();
  });
});
