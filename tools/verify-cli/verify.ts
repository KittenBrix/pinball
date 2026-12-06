/**
 * Verify replay files: npm run verify -- replays/run.json [more.json ...]
 * Exit code 0 if every replay is valid, 1 otherwise.
 */
import { readFileSync } from "node:fs";
import { verifyReplay, type Replay } from "@pinball/replay";
import { TABLES } from "./tables.ts";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: npm run verify -- <replay.json> [...]");
  process.exit(2);
}
let failed = 0;
for (const f of files) {
  const replay = JSON.parse(readFileSync(f, "utf8")) as Replay;
  const t0 = performance.now();
  const res = verifyReplay(replay, TABLES);
  const ms = (performance.now() - t0).toFixed(1);
  if (res.ok) {
    console.log(`OK    ${f}  table=${replay.tableId} seed=${replay.seed} ticks=${res.ticks} scores=${res.scores.join(",")} (${ms} ms)`);
  } else {
    failed++;
    console.log(`FAIL  ${f}  [${res.reason}] ${res.message}`);
  }
}
process.exit(failed ? 1 : 0);
