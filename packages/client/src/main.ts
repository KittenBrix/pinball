/// <reference types="vite/client" />
/**
 * Game flow:
 *
 *   Title ─▶ Main menu ─┬▶ Continue (last save) ──────────▶ Save menu
 *                       ├▶ New game ─▶ player name ───────▶ Save menu
 *                       ├▶ Load game ─▶ saves (play / export / delete, import)
 *                       ├▶ Free play ─▶ table select ─▶ free play (nothing saved)
 *                       └▶ Settings ─▶ Controls
 *
 *   Save menu ─┬▶ Story (current chapter's table)
 *              ├▶ Tables (unlocked; continue a saved run or start one)
 *              ├▶ Events (tables triggered from other tables)
 *              ├▶ High scores · Player · Export save
 *              └▶ Main menu
 *
 *   Run ─ pause (saves) ─▶ Resume / Settings / Save & quit
 *   Run ─ last ball lost ─▶ results (score, clear, story) ─▶ next story table / again / save menu
 *
 * Each game save keeps one run per table (its full state), so the player can
 * switch tables without losing progress. Runs autosave on pause and every
 * two minutes. Menus play the table on autopilot behind them.
 *
 * URL shortcuts: ?table=<id> goes straight into free play, ?debug=1 turns on
 * the speed overlay and console logs, ?camera=fit|follow.
 */
import { BALL_STRIDE, B_ACTIVE, B_X, B_Y, TICK_RATE, toFloat, type SimEvent, type Simulation, type TableDef } from "@pinball/sim";
import { TABLES } from "@pinball/tables";
import { verifyReplay } from "@pinball/replay";
import { Renderer } from "./renderer.ts";
import { Controls } from "./controls.ts";
import { Attract } from "./attract.ts";
import { GameSession } from "./game.ts";
import { DebugTools } from "./debug.ts";
import { UI, el, type Screen, type MenuItem } from "./ui.ts";
import type { CameraMode } from "./camera.ts";
import { loadSettings, saveSettings, DEFAULT_BINDINGS, ACTIONS, keyName, clampPlaySpeed, PLAY_SPEED, type Settings, type Action } from "./storage.ts";
import {
  newGameSave, listSaves, loadGameSave, writeGameSave, deleteGameSave, lastSaveId, exportGameSave, pickSaveFile,
  addScore, formatPlayTime, HIGH_SCORE_SLOTS, type GameSave, type TableSave,
} from "./saves.ts";
import { STORY_START, playableTables, checkClear, checkEvents, finishRun, rulesFor } from "./progression.ts";

const TICK_MS = 1000 / TICK_RATE;
const MAX_CATCHUP_TICKS = 5;
const GAME_OVER_DELAY_MS = 1800;
const READY_MS = 1500; // frozen countdown when play resumes with a ball in play
const AUTOSAVE_MS = 120_000;
const $ = (id: string) => document.getElementById(id)!;
const TABLE_IDS = Object.keys(TABLES);
const params = new URLSearchParams(location.search);
const DEBUG = params.get("debug") === "1";
const cameraParam = params.get("camera");

const settings: Settings = loadSettings();
const cameraMode = (): CameraMode | undefined =>
  cameraParam === "fit" || cameraParam === "follow" ? cameraParam : settings.camera === "auto" ? undefined : settings.camera;

// ------------------------------------------------------------------ state

type Phase = "menu" | "playing" | "paused" | "over";
let phase: Phase = "menu";
/** the game save in use (null on the title/main menu and in free play) */
let current: GameSave | null = null;
let session: GameSession | null = null;
interface RunReport { rank: number; storyNext?: string; storyComplete: boolean; unlocked: string[]; events: string[] }
/** what this run did to the save, for the results screen */
let report: RunReport = { rank: -1, storyComplete: false, unlocked: [], events: [] };
let attract = new Attract(TABLES[TABLE_IDS[0]!]!);
let shown: Simulation = attract.sim; // what the renderer is drawing
let prev = shown.save();
let gameOverAt = 0;
let readyUntil = 0;
let sinceAutosave = 0;

const renderer = await Renderer.create(shown, "fit"); // menus first: whole-table attract view
const controls = new Controls(renderer.app.canvas, settings.bindings);
const ui = new UI($("ui"));
const debug = new DebugTools($("speed"));
const applyDebug = () => { debug.showSpeed = DEBUG || settings.showSpeed; debug.logCollisions = DEBUG || settings.logCollisions; };
applyDebug();
debug.attach(shown, attract.sim.table.def);

function show(sim: Simulation, def: TableDef, camera = cameraMode()): void {
  shown = sim;
  prev = sim.save();
  renderer.setSim(sim, camera);
  debug.attach(sim, def);
}
function setAttractTable(id: string): void {
  if (attract.sim.table.def.id === id && shown === attract.sim) return;
  attract = new Attract(TABLES[id]!);
  show(attract.sim, TABLES[id]!, "fit"); // menus preview the whole table
}

// ------------------------------------------------------------------- HUD

function setHud(visible: boolean): void {
  $("hud").hidden = !visible;
  $("help").hidden = !visible;
}
function banner(text: string, ms = 0): void {
  const b = $("banner");
  b.textContent = text;
  b.hidden = !text;
  if (ms) setTimeout(() => { if (b.textContent === text) b.hidden = true; }, ms);
}
function log(msg: string): void {
  const e = $("log");
  e.innerHTML = [msg, ...e.innerHTML.split("<br>")].slice(0, 6).join("<br>");
}
const ballNo = (s: GameSession) => Math.min(s.ballsPerGame, Math.max(1, s.ballsUsed + (s.ballInPlay() ? 0 : 1)));
function updateHud(): void {
  if (!session) return;
  $("score").textContent = session.score.toLocaleString();
  $("level").textContent = String(session.level);
  $("balls").textContent = session.mode === "free" ? "Free play" : `Ball ${ballNo(session)} / ${session.ballsPerGame}`;
  $("speedx").textContent = `${settings.playSpeed.toFixed(1)}×`;
}

/** Set the play speed (stored, shown in the HUD). Affects game time only; the physics step is unchanged. */
function setPlaySpeed(v: number): void {
  settings.playSpeed = clampPlaySpeed(v);
  saveSettings(settings);
  $("speedx").textContent = `${settings.playSpeed.toFixed(1)}×`;
  banner(`Speed ${settings.playSpeed.toFixed(1)}×`, 1200);
}

// ------------------------------------------------------------- saving

/** Store the running table into the current save and write it. Shows an error screen if storage refuses. */
function persist(): boolean {
  if (!current) return true;
  if (session?.mode === "game" && !session.gameOver) current.tableSaves[session.def.id] = session.toTableSave();
  const err = writeGameSave(current);
  if (err) {
    banner("");
    const back = () => (session && phase === "paused" ? ui.show(pauseScreen()) : ui.show(hub()));
    ui.show(message("Save failed", err, [{ label: "OK", onSelect: back }]));
  }
  return !err;
}

// ------------------------------------------------------------------- flow

function startSession(s: GameSession): void {
  session = s;
  show(s.sim, s.def);
  phase = "playing";
  ui.hide();
  setHud(true);
  $("log").innerHTML = "";
  updateHud();
  controls.setEnabled(true);
  acc = 0;
  sinceAutosave = 0;
  report = { rank: -1, storyComplete: false, unlocked: [], events: [] };
  getReady();
  promptLaunch();
}

/** Resuming with a ball in play: freeze for a short countdown instead of dropping the player into a moving ball. */
function getReady(): void {
  readyUntil = session?.ballInPlay() ? performance.now() + READY_MS : 0;
}

function promptLaunch(): void {
  if (!session || session.ballInPlay() || session.gameOver) return;
  // touch-only devices launch by tapping the bottom centre of the table (see controls.ts)
  const coarse = matchMedia("(pointer: coarse)").matches;
  const verb = coarse ? "Tap" : "Press";
  const key = coarse ? "bottom centre" : keyName(settings.bindings.launch[0] ?? "Space");
  banner(session.mode === "free" ? `${verb} ${key} to launch` : `Ball ${session.ballsUsed + 1} of ${session.ballsPerGame} · ${verb.toLowerCase()} ${key}`);
}

function startFree(tableId: string): void {
  current = null;
  const seed = (Date.now() & 0x7fffffff) | 1;
  startSession(new GameSession(TABLES[tableId]!, "free", seed));
  log(`${tableId} · free play · seed ${seed}`);
}

/** Play a table in the current save: continue its saved run, or start one. */
function playTable(tableId: string, kind: TableSave["kind"], fresh = false): void {
  const save = current!;
  const saved = save.tableSaves[tableId];
  if (saved && !fresh) {
    const res = GameSession.fromTableSave(saved, TABLES);
    if (typeof res === "string") {
      ui.show(message("Can't continue this run", res, [
        { label: "Start a new run", onSelect: () => playTable(tableId, kind, true) },
        { label: "Back", onSelect: () => ui.show(hub()) },
      ]));
      return;
    }
    const go = () => { startSession(res.session); log(`continued ${tableId}`); };
    if (res.notes.length) {
      ui.show(message("Continuing a changed run", `Loaded, but ${res.notes.join(", ")}. The replay history continues in a new segment from this state.`, [
        { label: "Play", onSelect: go }, { label: "Back", onSelect: () => ui.show(hub()) },
      ]));
    } else go();
    return;
  }
  const seed = (Date.now() & 0x7fffffff) | 1;
  delete save.tableSaves[tableId];
  startSession(new GameSession(TABLES[tableId]!, "game", seed, settings.ballsPerGame, { kind }));
  persist(); // the run exists from the start
  log(`${tableId} · ${kind === "story" ? `story chapter ${save.progress.story.chapter}` : kind} · seed ${seed}`);
}

function pause(): void {
  if (phase !== "playing") return;
  phase = "paused";
  controls.setEnabled(false);
  banner("");
  if (session?.mode === "game" && !persist()) return; // the save-failed screen is showing
  ui.show(pauseScreen());
}

function resume(): void {
  if (!session) return;
  phase = "playing";
  ui.hide();
  controls.setEnabled(true); // keys still held from the menu are ignored until released
  acc = 0;
  getReady();
  promptLaunch();
}

function endRunToMenu(): void {
  session = null;
  phase = "menu";
  controls.setEnabled(false);
  setHud(false);
  banner("");
  setAttractTable(current?.progress.story.tableId ?? TABLE_IDS[0]!);
  ui.show(current ? hub() : mainMenu());
}

function onGameOver(): void {
  phase = "over";
  controls.setEnabled(false);
  banner("GAME OVER");
  gameOverAt = performance.now();
  if (current && session?.mode === "game") {
    const s = session;
    finishRun(current, s.def.id, s.kind, s.score, s.xp);
    report.rank = addScore(current, s.def.id, { name: current.playerName, score: s.score, date: new Date().toISOString() });
    persist();
  }
}

function afterGameOver(): void {
  banner("");
  ui.show(session?.mode === "game" ? resultsScreen(session) : freeOverScreen());
}

/** In-run progress (clear, story, events), checked after each frame's ticks. */
function checkProgress(events: SimEvent[]): void {
  if (!current || !session || session.mode !== "game") return;
  const run = { tableId: session.def.id, kind: session.kind, cleared: session.cleared };
  const res = checkClear(current, run, session.score);
  session.cleared = run.cleared;
  if (res) {
    banner("TABLE CLEARED!", 2500);
    log("Table cleared!");
    report.unlocked.push(...res.unlocked);
    for (const t of res.unlocked) log(`Unlocked ${t}`);
    if (res.storyNext) { report.storyNext = res.storyNext; log(`Story: next is ${res.storyNext}`); }
    if (res.storyComplete) { report.storyComplete = true; log("Story complete!"); }
  }
  for (const e of events) {
    if (e.type !== "levelUp") continue;
    for (const t of checkEvents(current, session.def.id, e.level)) {
      report.events.push(t);
      banner(`EVENT: ${t} unlocked`, 2500);
      log(`Event table ${t} is waiting in the save menu`);
    }
  }
}

// ----------------------------------------------------------------- screens

function titleScreen(): Screen {
  return {
    id: "title", variant: "title", title: "PINBALL", subtitle: "Press Start",
    items: [{ label: "Press Start", onSelect: () => ui.show(mainMenu()) }],
    onKey: (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return false;
      ui.show(mainMenu());
      return true;
    },
    onPad: () => { ui.show(mainMenu()); return true; },
  };
}

function saveLine(id: string): string {
  const s = listSaves().find((x) => x.id === id);
  return s ? `${s.playerName} · level ${s.level} · ${formatPlayTime(s.playTimeMs)} played` : "";
}

function mainMenu(focus = 0): Screen {
  current = null;
  const last = lastSaveId();
  return {
    id: "main", title: "PINBALL", focus,
    items: [
      { label: "Continue", hint: last ? saveLine(last) : "No saved games yet", disabled: !last, onSelect: () => openSave(last!) },
      { label: "New Game", hint: "Start a new save", onSelect: () => ui.show(newGameScreen()) },
      { label: "Load Game", hint: `${listSaves().length} saved game(s) · import a save file`, onSelect: () => ui.show(loadScreen()) },
      { label: "Free Play", hint: "Any table, unlimited balls and multiball, nothing saved", onSelect: () => ui.show(freeTableSelect()) },
      { label: "Settings", onSelect: () => ui.show(settingsScreen(() => ui.show(mainMenu(4)))) },
    ],
    onBack: () => ui.show(titleScreen()),
  };
}

function newGameScreen(): Screen {
  let name = `Player ${listSaves().length + 1}`;
  const create = () => {
    const save = newGameSave(name, STORY_START);
    const err = writeGameSave(save);
    if (err) { ui.show(message("Couldn't create the save", err, [{ label: "Back", onSelect: () => ui.show(mainMenu(1)) }])); return; }
    openSave(save.id);
  };
  return {
    id: "newgame", title: "New game", subtitle: "Your name",
    body: () => {
      const input = el("input", "ui-text");
      Object.assign(input, { value: name, maxLength: 16, spellcheck: false, autocomplete: "off" });
      input.dataset.autofocus = "";
      input.addEventListener("input", () => { name = input.value; });
      return input;
    },
    items: [{ label: "Start", onSelect: create }, { label: "Back", onSelect: () => ui.show(mainMenu(1)) }],
    onBack: () => ui.show(mainMenu(1)),
  };
}

function openSave(id: string): void {
  const save = loadGameSave(id);
  if (typeof save === "string") {
    ui.show(message("Can't open this save", save, [
      { label: "Delete it", onSelect: () => ui.show(confirm("Delete this save?", "This can't be undone.", "Delete", () => { deleteGameSave(id); ui.show(loadScreen()); }, () => ui.show(loadScreen()))) },
      { label: "Back", onSelect: () => ui.show(mainMenu()) },
    ]));
    return;
  }
  current = save;
  writeGameSave(save); // marks it most recent
  setAttractTable(save.progress.story.tableId ?? TABLE_IDS[0]!);
  ui.show(hub());
}

function loadScreen(focus = 0): Screen {
  current = null;
  const saves = listSaves();
  return {
    id: "load", title: "Load game", focus,
    subtitle: saves.length ? undefined : "No saved games yet.",
    items: [
      ...saves.map((s, i): MenuItem => ({
        label: s.playerName, value: () => `Lv ${s.level} · ${formatPlayTime(s.playTimeMs)}`,
        hint: `Last played ${new Date(s.updatedAt).toLocaleString()}`,
        onSelect: () => ui.show(saveOptions(s.id, i)),
      })),
      { label: "Import save file…", hint: "Load an exported (or hand-edited) save JSON", onSelect: () => { void importSave(); } },
      { label: "Back", onSelect: () => ui.show(mainMenu(2)) },
    ],
    onBack: () => ui.show(mainMenu(2)),
  };
}

function saveOptions(id: string, index: number): Screen {
  const back = () => ui.show(loadScreen(index));
  return {
    id: "saveopts", title: listSaves().find((s) => s.id === id)?.playerName ?? "Save", subtitle: saveLine(id),
    items: [
      { label: "Play", onSelect: () => openSave(id) },
      { label: "Export save file", hint: "Download this save as JSON (edit it and import it back)", onSelect: () => { const s = loadGameSave(id); if (typeof s !== "string") exportGameSave(s); } },
      { label: "Delete", onSelect: () => ui.show(confirm("Delete this save?", `${saveLine(id)}. This can't be undone.`, "Delete", () => { deleteGameSave(id); ui.show(loadScreen()); }, () => ui.show(saveOptions(id, index)))) },
      { label: "Back", onSelect: back },
    ],
    onBack: back,
  };
}

async function importSave(): Promise<void> {
  const res = await pickSaveFile();
  if (typeof res === "string") { ui.show(message("Import failed", res, [{ label: "Back", onSelect: () => ui.show(loadScreen()) }])); return; }
  const write = () => {
    const err = writeGameSave(res);
    ui.show(err
      ? message("Import failed", err, [{ label: "Back", onSelect: () => ui.show(loadScreen()) }])
      : message("Imported", `${res.playerName} is ready to play.`, [{ label: "Play", onSelect: () => openSave(res.id) }, { label: "Back", onSelect: () => ui.show(loadScreen()) }]));
  };
  if (listSaves().some((s) => s.id === res.id)) {
    ui.show(confirm("Replace existing save?", `A save with this id (${saveLine(res.id)}) exists. Importing replaces it.`, "Replace", write, () => ui.show(loadScreen())));
  } else write();
}

function runStatus(save: GameSave, tableId: string): string {
  const r = save.tableSaves[tableId];
  if (r) {
    const inPlay = r.state.balls.some((b) => b.active);
    return `Saved run: ${(r.state.players[0]?.score ?? 0).toLocaleString()} pts · ball ${Math.min(r.rules.ballsPerGame, r.rules.ballsUsed + (inPlay ? 0 : 1))}/${r.rules.ballsPerGame}`;
  }
  const c = save.progress.tableClears[tableId];
  return c ? `Cleared ×${c.clears} · best ${c.bestScore.toLocaleString()}` : `Clear at ${rulesFor(tableId).clearScore.toLocaleString()} pts`;
}

function hub(focus = 0): Screen {
  const save = current!;
  const story = save.progress.story;
  const playable = playableTables(save, TABLE_IDS);
  const cleared = Object.keys(save.progress.tableClears).length;
  const events = save.progress.pendingEvents;
  const toMain = () => { persist(); ui.show(mainMenu()); };
  return {
    id: "hub", title: save.playerName, focus,
    subtitle: `Level ${save.player.level} · ${save.player.xp} XP · ${formatPlayTime(save.playTimeMs)} played · ${save.player.creatures.length} creatures · ${cleared}/${TABLE_IDS.length} tables cleared`,
    items: [
      {
        label: story.complete ? "Story complete" : `Story · chapter ${story.chapter}`, disabled: story.complete || !story.tableId,
        value: () => story.tableId ?? "", hint: story.tableId ? runStatus(save, story.tableId) : "",
        onSelect: () => playTable(story.tableId!, "story"),
      },
      { label: "Tables", value: () => `${playable.length} unlocked`, onSelect: () => ui.show(tablesScreen()) },
      {
        label: "Events", value: () => String(events.length), disabled: events.length === 0,
        hint: events[0] ? `${events[0].tableId}: ${events[0].reason}` : "Events appear when something on a table triggers them",
        onSelect: () => ui.show(eventsScreen()),
      },
      { label: "High Scores", onSelect: () => ui.show(highScores(0, -1, () => ui.show(hub(3)))) },
      { label: "Player", onSelect: () => ui.show(playerScreen()) },
      { label: "Export save file", hint: "Download this save as JSON", onSelect: () => exportGameSave(save) },
      { label: "Main menu", onSelect: toMain },
    ],
    onFocus: (i) => { if (i === 0 && story.tableId) setAttractTable(story.tableId); },
    onBack: toMain,
  };
}

function tablesScreen(focus = 0): Screen {
  const save = current!;
  const ids = playableTables(save, TABLE_IDS);
  const back = () => ui.show(hub(1));
  return {
    id: "tables", title: "Tables", focus,
    items: [
      ...ids.map((id, i): MenuItem => ({
        label: id, value: () => (save.tableSaves[id] ? "Continue" : save.progress.tableClears[id] ? "Cleared" : "New"),
        hint: runStatus(save, id),
        onSelect: () => (save.tableSaves[id] ? ui.show(runOptions(id, i)) : playTable(id, id === save.progress.story.tableId ? "story" : "table")),
      })),
      { label: "Back", onSelect: back },
    ],
    onFocus: (i) => { if (i < ids.length) setAttractTable(ids[i]!); },
    onBack: back,
  };
}

function runOptions(tableId: string, index: number): Screen {
  const save = current!;
  const kind = save.tableSaves[tableId]?.kind ?? "table";
  const back = () => ui.show(tablesScreen(index));
  return {
    id: "runopts", title: tableId, subtitle: runStatus(save, tableId),
    items: [
      { label: "Continue run", onSelect: () => playTable(tableId, kind) },
      { label: "Start a new run", onSelect: () => ui.show(confirm("Start over?", "The saved run on this table will be replaced.", "Start new run", () => playTable(tableId, kind, true), back)) },
      { label: "Back", onSelect: back },
    ],
    onBack: back,
  };
}

function eventsScreen(): Screen {
  const save = current!;
  const back = () => ui.show(hub(2));
  return {
    id: "events", title: "Events",
    items: [
      ...save.progress.pendingEvents.map((ev): MenuItem => ({
        label: ev.tableId, value: () => (save.tableSaves[ev.tableId] ? "Continue" : "New"),
        hint: `${ev.reason} · from ${ev.fromTableId}`, onSelect: () => playTable(ev.tableId, "event"),
      })),
      { label: "Back", onSelect: back },
    ],
    onFocus: (i) => { const ev = save.progress.pendingEvents[i]; if (ev) setAttractTable(ev.tableId); },
    onBack: back,
  };
}

function playerScreen(): Screen {
  const save = current!;
  const p = save.player;
  const back = () => ui.show(hub(4));
  return {
    id: "player", title: save.playerName,
    body: () => {
      const t = el("table", "ui-scores");
      const row = (k: string, v: string) => { const tr = el("tr"); tr.append(el("td", "rank", k), el("td", "pts", v)); t.append(tr); };
      row("Level", `${p.level} (${p.xp} XP)`);
      row("Play time", formatPlayTime(save.playTimeMs));
      row("Story", save.progress.story.complete ? "complete" : `chapter ${save.progress.story.chapter}`);
      row("Tables cleared", `${Object.keys(save.progress.tableClears).length} / ${TABLE_IDS.length}`);
      row("Creatures", `${p.creatures.length} kept · ${p.creaturesCaught} caught`);
      row("Inventory", p.inventory.length ? p.inventory.map((i) => `${i.id} ×${i.count}`).join(", ") : "empty");
      row("Saved runs", Object.keys(save.tableSaves).join(", ") || "none");
      return t;
    },
    items: [{ label: "Back", onSelect: back }],
    onBack: back,
  };
}

function highScores(tableIndex: number, highlight: number, onDone: () => void): Screen {
  const id = TABLE_IDS[tableIndex]!;
  return {
    id: "scores", title: "High Scores", subtitle: current?.playerName,
    body: () => {
      const list = current?.highScores[id] ?? [];
      const table = el("table", "ui-scores");
      for (let i = 0; i < HIGH_SCORE_SLOTS; i++) {
        const e = list[i];
        const tr = el("tr", i === highlight ? "new" : "");
        tr.append(el("td", "rank", `${i + 1}.`), el("td", "name", e?.name ?? "---"), el("td", "pts", e ? e.score.toLocaleString() : "—"));
        table.append(tr);
      }
      return table;
    },
    items: [
      { label: "Table", value: () => id, onChange: (d) => ui.show(highScores((tableIndex + d + TABLE_IDS.length) % TABLE_IDS.length, -1, onDone)) },
      { label: "Done", onSelect: onDone },
    ],
    focus: highlight >= 0 ? 1 : 0,
    onBack: onDone,
  };
}

function resultsScreen(s: GameSession): Screen {
  const lines = [`${s.score.toLocaleString()} points on ${s.def.id}`];
  if (report.rank >= 0) lines.push(`#${report.rank + 1} in your high scores`);
  if (report.unlocked.length) lines.push(`Unlocked: ${report.unlocked.join(", ")}`);
  if (report.events.length) lines.push(`Event waiting: ${report.events.join(", ")}`);
  if (report.storyComplete) lines.push("Story complete!");
  const items: MenuItem[] = [];
  const next = report.storyNext;
  if (next) items.push({ label: `Next: ${next}`, hint: `Story chapter ${current!.progress.story.chapter}`, onSelect: () => playTable(next, "story") });
  if (s.kind !== "event") items.push({ label: "Play again", onSelect: () => playTable(s.def.id, s.kind, true) });
  items.push(
    { label: "High scores", onSelect: () => ui.show(highScores(TABLE_IDS.indexOf(s.def.id), report.rank, () => ui.show(resultsScreen(s)))) },
    { label: "Save menu", onSelect: endRunToMenu },
  );
  return { id: "results", title: s.cleared ? "Table cleared!" : "Game over", subtitle: lines.join(" · "), items, onBack: endRunToMenu };
}

function freeOverScreen(): Screen {
  return { id: "gameover", title: "Game over", items: [{ label: "Main menu", onSelect: endRunToMenu }], onBack: endRunToMenu };
}

function pauseScreen(focus = 0): Screen {
  const s = session!;
  const items: MenuItem[] = [{ label: "Resume", onSelect: resume }];
  items.push({ label: "Settings", onSelect: () => ui.show(settingsScreen(() => ui.show(pauseScreen(1)))) });
  if (s.mode === "game") {
    items.push({ label: "Save & Quit", hint: "Continue this run later from the save menu", onSelect: () => { if (persist()) endRunToMenu(); } });
  } else {
    items.push(
      { label: "Restart", onSelect: () => startFree(s.def.id) },
      { label: "Download replay", onSelect: downloadReplay },
      { label: "Verify replay", onSelect: () => ui.show(message("Verify replay", verifyText(), [{ label: "Back", onSelect: () => ui.show(pauseScreen(4)) }])) },
      { label: "Quit to menu", onSelect: endRunToMenu },
    );
  }
  return {
    id: "pause", title: "Paused", focus,
    subtitle: `${s.def.id} · ${s.score.toLocaleString()} pts${s.mode === "game" ? ` · ball ${ballNo(s)}/${s.ballsPerGame} · saved` : " · free play"}`,
    items, onBack: resume,
  };
}

function freeTableSelect(): Screen {
  const back = () => { setAttractTable(TABLE_IDS[0]!); ui.show(mainMenu(3)); };
  return {
    id: "tables-free", title: "Free play: choose a table",
    items: [
      ...TABLE_IDS.map((id): MenuItem => ({ label: id, value: () => `${TABLES[id]!.width} × ${TABLES[id]!.height}`, onSelect: () => startFree(id) })),
      { label: "Back", onSelect: back },
    ],
    onFocus: (i) => { if (i < TABLE_IDS.length) setAttractTable(TABLE_IDS[i]!); },
    onBack: back,
  };
}

function downloadReplay(): void {
  const replay = session!.replay();
  const blob = new Blob([JSON.stringify(replay)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `pinball-${replay.seed}-${replay.final.tick}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function verifyText(): string {
  const t0 = performance.now();
  const res = verifyReplay(session!.replay(), TABLES);
  const ms = (performance.now() - t0).toFixed(0);
  return res.ok ? `Replay OK: ${res.ticks} ticks re-simulated in ${ms} ms, score ${res.scores[0]}` : `Replay FAILED: ${res.message}`;
}

function settingsScreen(back: () => void, focus = 0): Screen {
  const cycle = <T,>(list: T[], cur: T, d: number) => list[(list.indexOf(cur) + d + list.length) % list.length]!;
  const commit = () => { saveSettings(settings); controls.setBindings(settings.bindings); applyDebug(); };
  const onOff = (v: boolean) => (v ? "On" : "Off");
  const self = (f: number) => () => ui.show(settingsScreen(back, f));
  return {
    id: "settings", title: "Settings", focus,
    items: [
      {
        label: "Camera", value: () => ({ auto: "Auto", fit: "Whole table", follow: "Follow ball" })[settings.camera],
        hint: "Auto follows the ball on tables too big to read whole. In game: wheel / + − zoom, C toggles, 0 whole table.",
        onChange: (d) => { settings.camera = cycle(["auto", "fit", "follow"] as Settings["camera"][], settings.camera, d); commit(); if (session) renderer.setSim(session.sim, cameraMode()); },
      },
      { label: "Balls per game", value: () => String(settings.ballsPerGame), hint: "Applies to new runs", onChange: () => { settings.ballsPerGame = settings.ballsPerGame === 3 ? 5 : 3; commit(); } },
      { label: "Controls", value: () => "›", onSelect: () => ui.show(controlsScreen(self(2))) },
      {
        label: "Play speed", value: () => `${settings.playSpeed.toFixed(1)}×`,
        hint: "0.1× to 2×. Slow motion to check fast collisions. In play: [ slower, ] faster",
        onChange: (d) => setPlaySpeed(settings.playSpeed + d * PLAY_SPEED.step),
      },
      { label: "Speed overlay", value: () => onOff(settings.showSpeed), hint: "Ball speeds in the top-left corner", onChange: () => { settings.showSpeed = !settings.showSpeed; commit(); } },
      { label: "Collision logs", value: () => onOff(settings.logCollisions), hint: "Every hit and launch in the browser console (F12)", onChange: () => { settings.logCollisions = !settings.logCollisions; commit(); } },
      { label: "Back", onSelect: back },
    ],
    onBack: back,
  };
}

function controlsScreen(back: () => void, focus = 0): Screen {
  const self = (f: number) => () => ui.show(controlsScreen(back, f));
  const commit = () => { saveSettings(settings); controls.setBindings(settings.bindings); };
  return {
    id: "controls", title: "Controls", focus,
    subtitle: "Choose an action, then press the key for it. Touch and gamepad controls stay as they are.",
    items: [
      ...ACTIONS.map((a, i): MenuItem => ({
        label: a.label, value: () => settings.bindings[a.id].map(keyName).join(", ") || "—",
        onSelect: () => ui.show(captureKey(a.id, a.label, (code) => {
          if (code) {
            for (const other of ACTIONS) settings.bindings[other.id] = settings.bindings[other.id].filter((c) => c !== code);
            settings.bindings[a.id] = [code];
            commit();
          }
          self(i)();
        })),
      })),
      { label: "Reset to defaults", onSelect: () => { settings.bindings = structuredClone(DEFAULT_BINDINGS); commit(); self(ACTIONS.length)(); } },
      { label: "Back", onSelect: back },
    ],
    onBack: back,
  };
}

function captureKey(action: Action, label: string, done: (code: string | null) => void): Screen {
  return {
    id: "capture", title: label, subtitle: "Press a key… (Esc to cancel)",
    // touch has no key to press: a visible item so the screen can always be left by tapping
    items: [{ label: "Cancel", onSelect: () => done(null) }],
    onKey: (e) => {
      if (e.repeat) return true;
      if (e.code === "Escape") { done(action === "pause" ? "Escape" : null); return true; }
      done(e.code);
      return true;
    },
    onPad: (b) => { if (b === 1) { done(null); return true; } return false; },
  };
}

function confirm(title: string, text: string, yes: string, onYes: () => void, onNo: () => void): Screen {
  return { id: "confirm", title, subtitle: text, focus: 1, items: [{ label: yes, onSelect: onYes }, { label: "Cancel", onSelect: onNo }], onBack: onNo };
}

function message(title: string, text: string, items: MenuItem[]): Screen {
  return { id: "message", title, subtitle: text, items, onBack: items[items.length - 1]?.onSelect };
}

// ------------------------------------------------------------ in-game keys

const ZOOM_STEP = 1.25;
const bound = (code: string) => ACTIONS.some((a) => settings.bindings[a.id].includes(code));
addEventListener("keydown", (e) => {
  if (phase !== "playing" || e.ctrlKey || e.metaKey || e.altKey) return;
  if (settings.bindings.pause.includes(e.code) && !e.repeat) { e.preventDefault(); pause(); return; }
  if (bound(e.code)) return; // a game key wins over a camera shortcut
  if (e.code === "BracketLeft") setPlaySpeed(settings.playSpeed - PLAY_SPEED.step);
  else if (e.code === "BracketRight") setPlaySpeed(settings.playSpeed + PLAY_SPEED.step);
  const cam = renderer.camera;
  if (e.code === "Equal" || e.code === "NumpadAdd") cam.zoomBy(ZOOM_STEP);
  else if (e.code === "Minus" || e.code === "NumpadSubtract") cam.zoomBy(1 / ZOOM_STEP);
  else if (e.code === "Digit0" || e.code === "Numpad0") cam.setMode("fit");
  else if (e.code === "KeyC") cam.toggleMode();
});
renderer.app.canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (phase === "playing") renderer.camera.zoomBy(Math.exp(-e.deltaY * 0.0015));
}, { passive: false });
$("pause").onclick = pause;
$("zoom-in").onclick = () => renderer.camera.zoomBy(ZOOM_STEP);
$("zoom-out").onclick = () => renderer.camera.zoomBy(1 / ZOOM_STEP);
$("cam-mode").onclick = () => renderer.camera.toggleMode();
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
addEventListener("pagehide", () => { if (phase === "playing" || phase === "paused") persist(); });
let padStartPrev = false;

// ------------------------------------------------------------------- loop

const events: SimEvent[] = [];
let acc = 0;
let last = performance.now();
renderer.app.ticker.add(() => {
  const now = performance.now();
  const dt = now - last;
  last = now;
  let input = 0;

  const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p);
  const start = !!pad?.buttons[9]?.pressed;
  if (start && !padStartPrev && phase === "playing") pause();
  padStartPrev = start;

  if (phase === "playing" && session && now < readyUntil) {
    banner(`Get ready… ${Math.ceil((readyUntil - now) / (READY_MS / 3))}`);
    acc = 0;
  } else if (phase === "playing" && session) {
    if (readyUntil) { readyUntil = 0; banner(""); }
    session.playTimeMs += dt;
    if (current) current.playTimeMs += dt;
    acc = Math.min(acc + dt * settings.playSpeed, MAX_CATCHUP_TICKS * TICK_MS); // play speed scales game time only
    let ended = false;
    while (acc >= TICK_MS && !ended) {
      prev.set(session.sim.state);
      input = controls.read();
      const res = session.step(input, events);
      debug.afterTick();
      acc -= TICK_MS;
      if (res === "ballLost") { log("Ball lost"); promptLaunch(); }
      if (res === "gameOver") ended = true;
    }
    checkProgress(events); // before game over, so a clear on the last tick is in the final save
    if (ended) onGameOver();
    for (const e of events.splice(0)) {
      debug.event(e);
      if (e.type === "launch") banner("");
      if (e.type === "bumper" && e.crit) log(`CRIT! +${e.score}`);
      if (e.type === "levelUp") log(`Level up! → ${e.level}`);
    }
    if (session && session.mode === "free" && !session.ballInPlay() && $("banner").hidden) promptLaunch();
    if (session && session.mode === "game" && phase === "playing" && (sinceAutosave += dt) >= AUTOSAVE_MS) { sinceAutosave = 0; persist(); }
    updateHud();
  } else if (phase === "menu") {
    acc = Math.min(acc + dt, MAX_CATCHUP_TICKS * TICK_MS);
    while (acc >= TICK_MS) {
      prev.set(attract.sim.state);
      attract.step();
      acc -= TICK_MS;
    }
  } else if (phase === "over" && now - gameOverAt > GAME_OVER_DELAY_MS && !ui.visible) {
    afterGameOver();
  }
  const alpha = phase === "playing" || phase === "menu" ? acc / TICK_MS : 1;
  renderer.draw(prev, alpha, [input]);
  debug.draw();
});

// dev hooks for automated tests and editing saves from the console
if (import.meta.env.DEV) {
  (globalThis as Record<string, unknown>).__pinball = {
    get camera() { return renderer.camera; },
    get phase() { return phase; },
    get save() { return current; },
    get session() { return session; },
    saves: { list: listSaves, load: loadGameSave, write: writeGameSave },
    ballsOnScreen: () => {
      const out: { x: number; y: number }[] = [];
      for (let b = 0; b < shown.layout.maxBalls; b++) {
        const o = shown.layout.balls + b * BALL_STRIDE;
        if (shown.state[o + B_ACTIVE]) out.push(renderer.camera.toScreen(toFloat(shown.state[o + B_X]!), toFloat(shown.state[o + B_Y]!)));
      }
      return out;
    },
  };
}

// ------------------------------------------------------------------ start

setHud(false);
const direct = params.get("table");
if (direct && TABLES[direct]) startFree(direct);
else ui.show(titleScreen());
