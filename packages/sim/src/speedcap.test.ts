import { describe, it, expect } from "vitest";
import { Simulation } from "./simulation.ts";
import type { TableDef } from "./table.ts";
import { STEP_RATE } from "./table.ts";
import { fx, toFloat } from "./fixed.ts";
import { B_ACTIVE, B_X, B_Y, B_VX, B_VY } from "./state.ts";

// open field, no gravity: only the speed cap changes the ball's speed
function table(extra: Partial<TableDef> = {}): TableDef {
  return {
    id: "speedcap-test", width: 100000, height: 100000, ballRadius: 10, gravity: 0, maxSpeed: 2000, restitution: 1,
    maxBalls: 1, drainY: 1e6, launcher: { x: 0, y: 0, speed: 0, speedJitter: 0 },
    walls: [], zones: [], posts: [], bumpers: [], flippers: [], punchers: [],
    ...extra,
  };
}

function ballAt(sim: Simulation, vx: number): number {
  const o = sim.layout.balls;
  sim.state[o + B_ACTIVE] = 1;
  sim.state[o + B_X] = fx(50000); sim.state[o + B_Y] = fx(50000);
  sim.state[o + B_VX] = fx(vx / STEP_RATE); sim.state[o + B_VY] = 0;
  return o;
}
const speedOf = (sim: Simulation, o: number) => Math.hypot(toFloat(sim.state[o + B_VX]!), toFloat(sim.state[o + B_VY]!)) * STEP_RATE;
const run = (sim: Simulation, ticks: number) => { for (let i = 0; i < ticks; i++) sim.step([0]); };

describe("soft speed cap", () => {
  it("leaves speeds at or below the cap untouched", () => {
    const sim = new Simulation(table(), 1, 1);
    const o = ballAt(sim, 1500);
    run(sim, 60);
    expect(speedOf(sim, o)).toBeCloseTo(1500, 0);
  });

  it("decays the excess exponentially with the configured half-life", () => {
    // 3 ticks = 50 ms: excess 2000 -> ~1000 -> ~500
    const sim = new Simulation(table({ overspeedHalfLifeMs: 50 }), 1, 1);
    const o = ballAt(sim, 4000);
    run(sim, 3);
    expect(speedOf(sim, o) - 2000).toBeGreaterThan(900);
    expect(speedOf(sim, o) - 2000).toBeLessThan(1100);
    run(sim, 3);
    expect(speedOf(sim, o) - 2000).toBeGreaterThan(450);
    expect(speedOf(sim, o) - 2000).toBeLessThan(550);
    run(sim, 60);
    expect(speedOf(sim, o)).toBeLessThan(2001);
    expect(speedOf(sim, o)).toBeGreaterThan(1999); // settles at the cap, not below
  });

  it("clamps instantly at the hard ceiling", () => {
    const sim = new Simulation(table({ hardMaxSpeed: 3000, overspeedHalfLifeMs: 1e9 }), 1, 1);
    const o = ballAt(sim, 20000);
    run(sim, 1);
    expect(speedOf(sim, o)).toBeLessThan(3001);
  });
});
