import { describe, it, expect } from "vitest";
import { Simulation } from "./simulation.ts";
import { compileTable } from "./table.ts";
import { testTable } from "./tables/testTable.ts";
import { encodeSnapshot, decodeSnapshot, SnapshotError } from "./snapshot.ts";
import { IN_LAUNCH, IN_LEFT, IN_RIGHT } from "./input.ts";
import { nextRng } from "./rng.ts";
import { H_RNG, H_PLAYERS, H_LAUNCH_CD, HEADER_SIZE, BALL_STRIDE, B_ACTIVE } from "./state.ts";

const table = compileTable(testTable);
const viaJson = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

describe("sim snapshot (editable JSON state)", () => {
  it("round-trips arbitrary states exactly", () => {
    const sim = new Simulation(table, 1, 2);
    let r = 12345;
    for (let trial = 0; trial < 200; trial++) {
      const st = new Int32Array(sim.layout.size);
      for (let i = 0; i < st.length; i++) { r = nextRng(r); st[i] = trial % 2 ? r : r >> 12; } // full-range and small values
      st[H_RNG] ||= 1;
      st[H_PLAYERS] = 1 + (trial % 4);
      st.fill(0, H_LAUNCH_CD + 1, HEADER_SIZE); // spare header slots are unused
      const L = sim.layout;
      for (let b = 0; b < L.maxBalls; b++) st[L.balls + b * BALL_STRIDE + B_ACTIVE] &= 1; // a flag
      // player slots beyond playerCount are not part of the snapshot
      for (let p = st[H_PLAYERS]!; p < 4; p++) st.fill(0, L.players + p * 4, L.players + p * 4 + 4);
      const back = decodeSnapshot(viaJson(encodeSnapshot(st, L)), table, L);
      expect(Array.from(back)).toEqual(Array.from(st));
    }
  });

  it("a played state resumes identically from JSON", () => {
    const a = new Simulation(table, 77, 1);
    const inputs = (t: number) => (t % 150 === 0 ? IN_LAUNCH : 0) | (t % 50 < 8 ? IN_LEFT : 0) | (t % 70 < 6 ? IN_RIGHT : 0);
    for (let t = 0; t < 900; t++) a.step([inputs(t)]);
    const b = new Simulation(table, 1, 1);
    b.state = decodeSnapshot(viaJson(encodeSnapshot(a.state, a.layout)), table, b.layout);
    expect(b.hash()).toBe(a.hash());
    for (let t = 900; t < 1800; t++) { a.step([inputs(t)]); b.step([inputs(t)]); }
    expect(b.hash()).toBe(a.hash());
  });

  it("is readable: real units", () => {
    const sim = new Simulation(table, 3, 1);
    sim.step([IN_LAUNCH]);
    const s = encodeSnapshot(sim.state, sim.layout);
    const ball = s.balls.find((b) => b.active)!;
    expect(ball.x).toBeCloseTo(table.def.launcher.x, 0);
    expect(Math.hypot(ball.vx, ball.vy)).toBeGreaterThan(2000); // launch speed, mm/s
    expect(Math.abs(s.flippers[0]!.angleDeg)).toBeLessThan(360);
  });

  it("an edited velocity takes effect", () => {
    const sim = new Simulation(table, 3, 1);
    sim.step([IN_LAUNCH]);
    const s = encodeSnapshot(sim.state, sim.layout);
    const ball = s.balls.find((b) => b.active)!;
    Object.assign(ball, { x: 200, y: 300, vx: 1000, vy: 0 });
    sim.state = decodeSnapshot(s, table, sim.layout);
    sim.step([0]);
    const after = encodeSnapshot(sim.state, sim.layout).balls.find((b) => b.active)!;
    expect(after.x).toBeGreaterThan(200 + 1000 / 60 - 1); // moved right ~16.7 mm in one tick
  });

  it("rejects snapshots that don't fit the table, with a readable message", () => {
    const sim = new Simulation(table, 3, 1);
    const s = encodeSnapshot(sim.state, sim.layout);
    expect(() => decodeSnapshot({ ...s, balls: s.balls.slice(1) }, table, sim.layout)).toThrow(SnapshotError);
    expect(() => decodeSnapshot({ ...s, balls: s.balls.slice(1) }, table, sim.layout)).toThrow(/balls has/);
    expect(() => decodeSnapshot({ ...s, tick: "soon" as unknown as number }, table, sim.layout)).toThrow(/tick must be a number/);
    expect(() => decodeSnapshot({ ...s, rng: 0 }, table, sim.layout)).toThrow(/rng/);
    expect(() => decodeSnapshot({ ...s, format: 99 }, table, sim.layout)).toThrow(/format/);
  });
});
