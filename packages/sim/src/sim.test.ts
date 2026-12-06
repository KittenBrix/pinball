import { describe, it, expect } from "vitest";
import { Simulation } from "./simulation.ts";
import { testTable } from "./tables/testTable.ts";
import { IN_LAUNCH, IN_LEFT, IN_RIGHT, IN_SPECIAL } from "./input.ts";
import { B_ACTIVE, B_X, B_Y, BALL_STRIDE } from "./state.ts";
import { nextRng, seedRng } from "./rng.ts";
import { fx } from "./fixed.ts";
import type { SimEvent } from "./step.ts";

/** Deterministic pseudo-random input script (its own RNG, independent of the sim's). */
function scriptedInputs(seed: number, ticks: number, players = 1): number[][] {
  let r = seedRng(seed);
  const out: number[][] = [];
  const held = new Array(players).fill(0);
  for (let t = 0; t < ticks; t++) {
    const row: number[] = [];
    for (let p = 0; p < players; p++) {
      r = nextRng(r);
      if ((r >>> 0) % 7 === 0) held[p] ^= [IN_LEFT, IN_RIGHT, IN_LEFT | IN_RIGHT, IN_SPECIAL][(r >>> 8) & 3]!;
      row.push(held[p] | (t % 150 === 0 ? IN_LAUNCH : 0));
    }
    out.push(row);
  }
  return out;
}

function run(seed: number, inputs: number[][], players = 1): Simulation {
  const sim = new Simulation(testTable, seed, players);
  for (const row of inputs) sim.step(row);
  return sim;
}

describe("simulation determinism", () => {
  it("same seed + inputs => same final hash", () => {
    const inputs = scriptedInputs(42, 3600);
    expect(run(7, inputs).hash()).toBe(run(7, inputs).hash());
  });

  it("different seed => different result", () => {
    const inputs = scriptedInputs(42, 3600);
    expect(run(7, inputs).hash()).not.toBe(run(8, inputs).hash());
  });

  it("save / restore / re-simulate reproduces the same result (rollback)", () => {
    const inputs = scriptedInputs(3, 2400);
    const reference = run(11, inputs);

    const sim = new Simulation(testTable, 11, 1);
    let snapshot = sim.save();
    for (let t = 0; t < inputs.length; t++) {
      if (t % 10 === 0) snapshot = sim.save();
      // simulate a misprediction: step with wrong input, then roll back and redo
      if (t % 10 === 9) {
        const wrong = sim.save();
        sim.step([IN_LEFT | IN_RIGHT]);
        sim.restore(wrong);
      }
      sim.step(inputs[t]!);
      if (t % 37 === 0 && t > 10) {
        // full rollback to the last snapshot and replay forward
        const from = snapshot[0]!; // tick the snapshot was taken at
        sim.restore(snapshot);
        for (let k = from; k <= t; k++) sim.step(inputs[k]!);
      }
    }
    expect(sim.hash()).toBe(reference.hash());
  });

  it("supports 4 players with 3 balls without balls leaving the table", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const inputs = scriptedInputs(seed * 13, 60 * 60, 4);
      const sim = new Simulation(testTable, seed, 4);
      const events: SimEvent[] = [];
      for (const row of inputs) {
        sim.step(row, events);
        for (let b = 0; b < sim.layout.maxBalls; b++) {
          const o = sim.layout.balls + b * BALL_STRIDE;
          if (!sim.state[o + B_ACTIVE]) continue;
          expect(sim.state[o + B_X]!).toBeGreaterThan(fx(-1));
          expect(sim.state[o + B_X]!).toBeLessThan(fx(601));
          expect(sim.state[o + B_Y]!).toBeGreaterThan(fx(-1));
        }
      }
      expect(events.some((e) => e.type === "launch")).toBe(true);
    }
  });
});
