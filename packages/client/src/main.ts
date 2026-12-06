import { Simulation, compileTable, TICK_RATE, PLAYER_STRIDE, P_SCORE, P_XP, P_LEVEL, type SimEvent } from "@pinball/sim";
import { TABLES } from "@pinball/tables";
import { ReplayRecorder, verifyReplay, type Replay } from "@pinball/replay";
import { Renderer } from "./renderer.ts";
import { Controls } from "./controls.ts";

const TICK_MS = 1000 / TICK_RATE;
const MAX_CATCHUP_TICKS = 5;
// ?table=<id> picks a baked table (default: the first one)
const tableId = new URLSearchParams(location.search).get("table") ?? Object.keys(TABLES)[0]!;
const tableDef = TABLES[tableId];
if (!tableDef) throw new Error(`unknown table ${tableId}; have ${Object.keys(TABLES).join(", ")}`);
const table = compileTable(tableDef);
const $ = (id: string) => document.getElementById(id)!;

let seed = (Date.now() & 0x7fffffff) | 1;
let sim = new Simulation(table, seed, 1);
let recorder = new ReplayRecorder({ table, seed, playerCount: 1 });
let prev = sim.save();
let lastReplay: Replay | undefined;

const renderer = await Renderer.create(sim);
const controls = new Controls(renderer.app.canvas);

function log(msg: string): void {
  const el = $("log");
  el.innerHTML = [msg, ...el.innerHTML.split("<br>")].slice(0, 6).join("<br>");
}

function restart(): void {
  seed = (Date.now() & 0x7fffffff) | 1;
  sim.state = new Simulation(table, seed, 1).state;
  recorder = new ReplayRecorder({ table, seed, playerCount: 1 });
  prev = sim.save();
  log(`new run, seed ${seed}`);
}

function snapshotReplay(): Replay {
  // finish() is non-destructive: the run keeps recording afterwards
  return (lastReplay = recorder.finish(sim));
}

$("restart").onclick = restart;
$("download").onclick = () => {
  const replay = snapshotReplay();
  const blob = new Blob([JSON.stringify(replay)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `pinball-${replay.seed}-${replay.final.tick}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
};
$("verify").onclick = () => {
  const replay = lastReplay ?? snapshotReplay();
  const t0 = performance.now();
  const res = verifyReplay(replay, TABLES);
  const ms = (performance.now() - t0).toFixed(0);
  log(res.ok ? `replay OK: ${res.ticks} ticks re-simulated in ${ms} ms, score ${res.scores[0]}` : `replay FAILED: ${res.message}`);
  lastReplay = undefined;
};

// fixed-timestep loop: the sim always advances in whole ticks, rendering interpolates between them
const events: SimEvent[] = [];
let acc = 0;
let last = performance.now();
renderer.app.ticker.add(() => {
  const now = performance.now();
  acc = Math.min(acc + (now - last), MAX_CATCHUP_TICKS * TICK_MS);
  last = now;
  let input = controls.read();
  while (acc >= TICK_MS) {
    prev.set(sim.state);
    input = controls.read();
    const tick = sim.tick;
    sim.step([input], events);
    recorder.record(tick, [input], sim);
    acc -= TICK_MS;
  }
  for (const e of events.splice(0)) {
    if (e.type === "bumper" && e.crit) log(`CRIT! +${e.score}`);
    if (e.type === "levelUp") log(`Level up! → ${e.level}`);
    if (e.type === "drain") log("drained");
  }
  renderer.draw(prev, acc / TICK_MS, [input]);
  const po = sim.layout.players + 0 * PLAYER_STRIDE;
  $("score").textContent = String(sim.state[po + P_SCORE]);
  $("xp").textContent = String(sim.state[po + P_XP]);
  $("level").textContent = String(sim.state[po + P_LEVEL]);
  $("tick").textContent = String(sim.tick);
});

log(`table ${tableId}, seed ${seed}: press Space to launch`);
