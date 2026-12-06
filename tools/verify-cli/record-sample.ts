/**
 * Record a bot-played sample replay: npm run record-sample -- [seed] [seconds] [players]
 * Writes replays/sample-<seed>.json
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { Simulation, compileTable, nextRng, IN_LAUNCH, IN_LEFT, IN_RIGHT, IN_SPECIAL } from "@pinball/sim";
import { TABLES } from "@pinball/tables";
import { ReplayRecorder } from "@pinball/replay";

const seed = Number(process.argv[2] ?? 1234);
const seconds = Number(process.argv[3] ?? 120);
const players = Number(process.argv[4] ?? 1);

const table = compileTable(TABLES["demo-01"]!);
const sim = new Simulation(table, seed, players);
const rec = new ReplayRecorder({ table, seed, playerCount: players, meta: { recordedBy: "record-sample bot" } });
let r = seed ^ 0x5bd1e995;
const held = new Array(players).fill(0);
for (let t = 0; t < seconds * 60; t++) {
  const row = held.map((h, p) => {
    r = nextRng(r);
    if ((r >>> 0) % 8 === 0) held[p] = h ^ [IN_LEFT, IN_RIGHT, IN_LEFT | IN_RIGHT, IN_SPECIAL][(r >>> 5) & 3]!;
    return held[p] | (t % 180 === p * 7 ? IN_LAUNCH : 0);
  });
  sim.step(row);
  rec.record(t, row, sim);
}
const replay = rec.finish(sim);
mkdirSync("replays", { recursive: true });
const file = `replays/sample-${seed}.json`;
writeFileSync(file, JSON.stringify(replay));
console.log(`wrote ${file}: ${replay.final.tick + 1} ticks, ${JSON.stringify(replay).length} bytes, scores ${replay.final.scores}`);
