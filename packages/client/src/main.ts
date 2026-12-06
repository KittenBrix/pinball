/// <reference types="vite/client" />
import { Simulation, compileTable, TICK_RATE, STEP_RATE, PLAYER_STRIDE, P_SCORE, P_XP, P_LEVEL, BALL_STRIDE, B_ACTIVE, B_X, B_Y, B_VX, B_VY, toFloat, type SimEvent } from "@pinball/sim";
import { TABLES } from "@pinball/tables";
import { ReplayRecorder, verifyReplay, type Replay } from "@pinball/replay";
import { Renderer } from "./renderer.ts";
import { Controls } from "./controls.ts";
import type { CameraMode } from "./camera.ts";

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

// ?camera=fit|follow (default: follow only when the whole table would be too small to read)
const cameraParam = new URLSearchParams(location.search).get("camera");
const renderer = await Renderer.create(sim, cameraParam === "fit" || cameraParam === "follow" ? (cameraParam as CameraMode) : undefined);
const camera = renderer.camera;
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
  camera.snap();
  log(`new run, seed ${seed}`);
}

function snapshotReplay(): Replay {
  // finish() is non-destructive: the run keeps recording afterwards
  return (lastReplay = recorder.finish(sim));
}

$("restart").onclick = restart;

// ---- camera controls: wheel / + - to zoom, 0 = whole table, C = toggle fit/follow
const camLabel = () => { $("cam-mode").textContent = camera.mode === "fit" ? "Camera: fit" : `Camera: follow ×${camera.zoom.toFixed(1)}`; };
const ZOOM_STEP = 1.25;
renderer.app.canvas.addEventListener("wheel", (e) => { e.preventDefault(); camera.zoomBy(Math.exp(-e.deltaY * 0.0015)); camLabel(); }, { passive: false });
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser zoom (Ctrl +/-/0) alone
  if (e.code === "Equal" || e.code === "NumpadAdd") camera.zoomBy(ZOOM_STEP);
  else if (e.code === "Minus" || e.code === "NumpadSubtract") camera.zoomBy(1 / ZOOM_STEP);
  else if (e.code === "Digit0" || e.code === "Numpad0") camera.setMode("fit");
  else if (e.code === "KeyC") camera.toggleMode();
  else return;
  camLabel();
});
$("zoom-in").onclick = () => { camera.zoomBy(ZOOM_STEP); camLabel(); };
$("zoom-out").onclick = () => { camera.zoomBy(1 / ZOOM_STEP); camLabel(); };
$("cam-mode").onclick = () => { camera.toggleMode(); camLabel(); };
camLabel();

// ---- table picker (reloads with ?table=)
const picker = $("table-pick") as HTMLSelectElement;
for (const id of Object.keys(TABLES)) picker.add(new Option(`${id} (${TABLES[id]!.width}×${TABLES[id]!.height})`, id, false, id === tableId));
picker.onchange = () => { const q = new URLSearchParams(location.search); q.set("table", picker.value); location.search = q.toString(); };

// dev hook for automated tests: where the balls are on screen right now
if (import.meta.env.DEV) {
  (globalThis as Record<string, unknown>).__pinball = {
    camera,
    ballsOnScreen: () => {
      const out: { x: number; y: number }[] = [];
      for (let b = 0; b < sim.layout.maxBalls; b++) {
        const o = sim.layout.balls + b * BALL_STRIDE;
        if (sim.state[o + B_ACTIVE]) out.push(camera.toScreen(toFloat(sim.state[o + B_X]!), toFloat(sim.state[o + B_Y]!)));
      }
      return out;
    },
  };
}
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

// ---- speed debug: live per-ball speeds (top-left overlay) and, once per sim
// second (TICK_RATE ticks), the fastest speed seen that second as a console log.
// Speeds are sampled after every tick, in mm/s.
const SPEED_CAP = toFloat(table.maxSpeed) * STEP_RATE;
const SPEED_TOLERANCE = 0.5; // mm/s of fixed-point rounding slack
let windowMax = 0;
let windowTicks = 0;
let windowOverTicks = 0; // ticks this second with any ball above the cap
let allTimeMax = 0;
let overCount = 0;
function ballSpeeds(): (number | null)[] {
  const out: (number | null)[] = [];
  for (let b = 0; b < sim.layout.maxBalls; b++) {
    const o = sim.layout.balls + b * BALL_STRIDE;
    out.push(sim.state[o + B_ACTIVE] ? Math.hypot(toFloat(sim.state[o + B_VX]!), toFloat(sim.state[o + B_VY]!)) * STEP_RATE : null);
  }
  return out;
}
function sampleSpeeds(): void {
  let anyOver = false;
  for (const v of ballSpeeds()) {
    if (v === null) continue;
    if (v > windowMax) windowMax = v;
    if (v > SPEED_CAP + SPEED_TOLERANCE) anyOver = true;
  }
  if (anyOver) windowOverTicks++;
  if (++windowTicks < TICK_RATE) return;
  const over = windowMax > SPEED_CAP + SPEED_TOLERANCE;
  if (over) overCount++;
  allTimeMax = Math.max(allTimeMax, windowMax);
  console.log(`[speed] tick=${sim.tick} max=${windowMax.toFixed(1)} cap=${SPEED_CAP.toFixed(1)} over=${over} overMs=${Math.round((windowOverTicks * 1000) / TICK_RATE)}`);
  windowMax = 0;
  windowTicks = 0;
  windowOverTicks = 0;
}
function drawSpeeds(): void {
  const lines = ballSpeeds().map((v, b) => {
    if (v === null) return `ball ${b + 1}:      -`;
    const txt = `ball ${b + 1}: ${v.toFixed(0).padStart(6)} mm/s`;
    return v > SPEED_CAP + SPEED_TOLERANCE ? `<span class="over">${txt}</span>` : txt;
  });
  lines.push(`cap:    ${SPEED_CAP.toFixed(0).padStart(6)} mm/s`, `peak:   ${allTimeMax.toFixed(0).padStart(6)} mm/s`, `seconds over cap: ${overCount}`);
  $("speed").innerHTML = lines.join("\n");
}

// ---- collision log: one "[hit]" console line per impact (walls, posts,
// bumpers, flippers, other balls), plus "[launch]". Speeds in mm/s.
const mmps = (v: number) => toFloat(v) * STEP_RATE;
// compiled wall segments -> the authored wall they came from
const segmentWall: string[] = [];
tableDef.walls.forEach((w, i) => {
  const n = w.closed ? w.points.length : w.points.length - 1;
  for (let k = 0; k < n; k++) segmentWall.push(w.id ?? `wall-${i}`);
});
function hitTarget(e: Extract<SimEvent, { type: "hit" }>): string {
  switch (e.kind) {
    case "wall": return segmentWall[e.index] ?? `wall-seg-${e.index}`;
    case "flipper": return `flipper-${e.index + 1}`;
    case "bumper": return `bumper-${e.index + 1}`;
    case "post": return `post-${e.index + 1}`;
    case "ball": return `ball-${e.index + 1}`;
  }
}
function logEvent(e: SimEvent): void {
  if (e.type === "hit") {
    const after = mmps(e.after);
    console.log(`[hit] tick=${e.tick} ball=${e.ball + 1} kind=${e.kind} target=${hitTarget(e)} impact=${mmps(e.impact).toFixed(1)} before=${mmps(e.before).toFixed(1)} after=${after.toFixed(1)} over=${after > SPEED_CAP + SPEED_TOLERANCE}`);
  } else if (e.type === "launch") {
    console.log(`[launch] tick=${e.tick} ball=${e.ball + 1} speed=${mmps(e.speed).toFixed(1)} over=${mmps(e.speed) > SPEED_CAP + SPEED_TOLERANCE}`);
  }
}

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
    sampleSpeeds();
    acc -= TICK_MS;
  }
  for (const e of events.splice(0)) {
    logEvent(e);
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
  drawSpeeds();
});

log(`table ${tableId}, seed ${seed}: press Space to launch`);
