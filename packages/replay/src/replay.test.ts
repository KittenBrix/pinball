import { describe, it, expect } from "vitest";
import { Simulation, testTable, compileTable, IN_LAUNCH, IN_LEFT, IN_RIGHT, nextRng } from "@pinball/sim";
import { ReplayRecorder, verifyReplay, InputTrackReader, InputTrackWriter, type Replay } from "./replay.ts";

const tables = { [testTable.id]: testTable };

function recordRun(seed: number, ticks: number, players = 2): Replay {
  const table = compileTable(testTable);
  const sim = new Simulation(table, seed, players);
  const rec = new ReplayRecorder({ table, seed, playerCount: players, checkpointEvery: 60 });
  let r = 99;
  const held = new Array(players).fill(0);
  for (let t = 0; t < ticks; t++) {
    const row = held.map((h, p) => {
      r = nextRng(r);
      if ((r >>> 0) % 11 === 0) held[p] ^= (r >>> 4) & 1 ? IN_LEFT : IN_RIGHT;
      return held[p] | (t % 200 === p ? IN_LAUNCH : 0);
    });
    sim.step(row);
    rec.record(t, row, sim);
  }
  return rec.finish(sim);
}

describe("replay", () => {
  it("run-length tracks round-trip", () => {
    const w = new InputTrackWriter();
    const bits = [0, 0, 1, 1, 1, 3, 0, 0, 2];
    bits.forEach((b, t) => w.push(t, b));
    const rd = new InputTrackReader(w.data);
    expect(bits.map((_, t) => rd.bitsAt(t))).toEqual(bits);
  });

  it("a recorded run verifies", () => {
    const replay = recordRun(5, 60 * 30);
    const res = verifyReplay(replay, tables);
    expect(res.ok).toBe(true);
  });

  it("survives JSON round trip and stays small", () => {
    const replay = recordRun(5, 60 * 60);
    const json = JSON.stringify(replay);
    expect(verifyReplay(JSON.parse(json), tables).ok).toBe(true);
    expect(json.length).toBeLessThan(60_000);
  });

  it("detects a tampered input and locates the divergence", () => {
    const replay = recordRun(6, 60 * 30);
    const track = replay.inputs[0]!;
    // flip the bits of an input change in the middle of the run
    const idx = (track.length >> 2) * 2 + 1;
    track[idx] = track[idx]! ^ IN_LEFT;
    const res = verifyReplay(replay, tables);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(["checkpoint", "final"]).toContain(res.reason);
  });

  it("detects a faked score", () => {
    const replay = recordRun(7, 60 * 20);
    replay.final.scores[0]! += 1000;
    const res = verifyReplay(replay, tables);
    expect(res.ok).toBe(false);
  });

  it("rejects a modified table", () => {
    const replay = recordRun(8, 60);
    const res = verifyReplay(replay, { [testTable.id]: { ...testTable, gravity: 1200 } });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("table-hash");
  });
});
