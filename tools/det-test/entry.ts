/** Bundled for browsers by det-test.ts. Runs a fixed scripted match and returns per-second state hashes. */
import { Simulation, compileTable, nextRng, IN_LAUNCH, IN_LEFT, IN_RIGHT, IN_SPECIAL } from "@pinball/sim";
import { TABLES } from "@pinball/tables";

export function runDetScript(seconds: number): string[] {
  const players = 4;
  const sim = new Simulation(compileTable(TABLES["demo-01"]!), 424242, players);
  let r = 99991;
  const held = [0, 0, 0, 0];
  const hashes: string[] = [];
  for (let t = 0; t < seconds * 60; t++) {
    const row = held.map((h, p) => {
      r = nextRng(r);
      if ((r >>> 0) % 6 === 0) held[p] = h ^ [IN_LEFT, IN_RIGHT, IN_LEFT | IN_RIGHT, IN_SPECIAL][(r >>> 7) & 3]!;
      return held[p]! | (t % 120 === p * 3 ? IN_LAUNCH : 0);
    });
    sim.step(row);
    if ((t + 1) % 60 === 0) hashes.push(sim.hash());
  }
  return hashes;
}
(globalThis as Record<string, unknown>).runDetScript = runDetScript;
