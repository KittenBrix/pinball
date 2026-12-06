import { describe, it, expect } from "vitest";
import { compileTable, Simulation, IN_LAUNCH } from "@pinball/sim";
import { TABLES } from "../baked/index.ts";
import { bakeAll } from "../../../tools/bake-tables/bake.ts";

describe("baked tables", () => {
  it("are up to date with their sources (run `npm run bake` if this fails)", async () => {
    const fresh: Map<string, { json: string }> = await bakeAll();
    for (const [id, { json }] of fresh) {
      expect(JSON.stringify(TABLES[id]), `table ${id} is stale`).toBe(JSON.stringify(JSON.parse(json)));
    }
    expect(Object.keys(TABLES).sort()).toEqual([...fresh.keys()].sort());
  });

  it("compile and run", () => {
    for (const def of Object.values(TABLES)) {
      const sim = new Simulation(compileTable(def), 1, 1);
      for (let t = 0; t < 600; t++) sim.step([t === 0 ? IN_LAUNCH : 0]);
      expect(sim.tick).toBe(600);
    }
  });
});
