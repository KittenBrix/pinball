import { describe, it, expect } from "vitest";
import { Simulation } from "./simulation.ts";
import type { TableDef } from "./table.ts";
import { fx, toFloat } from "./fixed.ts";
import { B_ACTIVE, B_X, B_Y, B_VX, B_VY } from "./state.ts";

function table(): TableDef {
  return {
    id: "oneway-test", width: 1000, height: 1000, ballRadius: 10, gravity: 0, maxSpeed: 20000, restitution: 0.5,
    maxBalls: 1, drainY: 5000, launcher: { x: 0, y: 0, speed: 0, speedJitter: 0 },
    walls: [{ points: [[100, 500], [300, 500]], oneWay: [0, -1] }], // balls may cross upward only
    zones: [], posts: [], bumpers: [], flippers: [], punchers: [],
  };
}

function placeBall(sim: Simulation, x: number, y: number, vy: number): number {
  const o = sim.layout.balls;
  sim.state[o + B_ACTIVE] = 1;
  sim.state[o + B_X] = fx(x); sim.state[o + B_Y] = fx(y);
  sim.state[o + B_VX] = 0; sim.state[o + B_VY] = fx(vy / 240);
  return o;
}

describe("one-way walls", () => {
  it("bounces a ball crossing it in the blocked direction", () => {
    const sim = new Simulation(table(), 1, 1);
    const o = placeBall(sim, 200, 470, 600); // moving down, onto the wall at y=500
    for (let i = 0; i < 60; i++) sim.step([0]);
    expect(toFloat(sim.state[o + B_Y]!)).toBeLessThan(500); // still above the wall
    expect(toFloat(sim.state[o + B_VY]!) * 240).toBeLessThan(0); // bounced back up
  });

  it("lets a ball cross in the pass direction", () => {
    const sim = new Simulation(table(), 1, 1);
    const o = placeBall(sim, 200, 530, -600); // moving up, through the wall
    for (let i = 0; i < 60; i++) sim.step([0]);
    expect(toFloat(sim.state[o + B_Y]!)).toBeLessThan(470); // went well past the wall
  });

  it("two-sided walls still block both ways", () => {
    const def = table();
    def.walls = [{ points: [[100, 500], [300, 500]] }];
    const sim = new Simulation(def, 1, 1);
    const o = placeBall(sim, 200, 530, -600);
    for (let i = 0; i < 60; i++) sim.step([0]);
    expect(toFloat(sim.state[o + B_Y]!)).toBeGreaterThan(500);
  });
});
