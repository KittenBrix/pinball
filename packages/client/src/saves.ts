/**
 * Game saves: any number of them, each a self-contained JSON document that can
 * be exported, edited by hand and imported again.
 *
 *   GameSave            one player's whole game
 *     player            level, xp, inventory, creatures
 *     progress          story position, unlocked tables, clears, pending event tables
 *     highScores        per table
 *     tableSaves        one active run per table (continue a table without losing another)
 *       TableSave       one run in progress
 *         state         the full simulation state in real units (see @pinball/sim snapshot.ts)
 *         stateHash     hash of `state` when written; a mismatch on load means it was edited
 *         rules         balls per game / balls used
 *         effects       timed run effects (reserved: the sim has none yet)
 *         history       replay segments, oldest first, so the run stays verifiable
 *
 * Loading a table save restores `state` directly: no replaying from the start,
 * however long the run.
 */
import type { SimSnapshot } from "@pinball/sim";
import type { Replay } from "@pinball/replay";

export const GAME_SAVE_FORMAT = 1;
export const TABLE_SAVE_FORMAT = 1;

export interface InventoryItem { id: string; count: number; data?: Record<string, unknown> }
export interface Creature {
  /** unique within the save */
  id: string;
  species: string;
  nickname?: string;
  level: number;
  xp: number;
  /** table it was caught on, and when */
  caughtOn?: string;
  caughtAt?: string;
  data?: Record<string, unknown>;
}
export interface TableClear { clears: number; firstClearedAt: string; lastClearedAt: string; bestScore: number }
export interface PendingEvent { tableId: string; fromTableId: string; triggeredAt: string; reason: string }
export interface ScoreEntry { name: string; score: number; date: string }

/** A timed effect active during a run (reserved for upcoming table features). */
export interface RunEffect { id: string; kind: string; ticksLeft: number; data?: Record<string, unknown> }

export interface TableSave {
  format: number;
  tableId: string;
  /** "story" / "event" / "table": how the run was started */
  kind: "story" | "event" | "table";
  createdAt: string;
  updatedAt: string;
  /** time spent playing this run */
  playTimeMs: number;
  seed: number;
  rules: { ballsPerGame: number; ballsUsed: number };
  effects: RunEffect[];
  /** has the clear score been reached in this run */
  cleared: boolean;
  state: SimSnapshot;
  stateHash: string;
  build: { simBuildId: string; tableHash: string };
  history: Replay[];
}

export interface GameSave {
  format: number;
  id: string;
  playerName: string;
  createdAt: string;
  updatedAt: string;
  /** total time spent playing tables in this save */
  playTimeMs: number;
  player: {
    level: number;
    xp: number;
    inventory: InventoryItem[];
    creatures: Creature[];
    /** every creature ever caught, including ones no longer kept */
    creaturesCaught: number;
  };
  progress: {
    story: { chapter: number; tableId: string | null; complete: boolean };
    unlockedTables: string[];
    tableClears: Record<string, TableClear>;
    pendingEvents: PendingEvent[];
  };
  highScores: Record<string, ScoreEntry[]>;
  tableSaves: Record<string, TableSave>;
}

export const HIGH_SCORE_SLOTS = 10;

// ------------------------------------------------------------------ creation

export function newGameSave(playerName: string, storyStart: string): GameSave {
  const now = new Date().toISOString();
  return {
    format: GAME_SAVE_FORMAT,
    id: newId(),
    playerName: playerName.trim().slice(0, 16) || "Player",
    createdAt: now, updatedAt: now, playTimeMs: 0,
    player: { level: 0, xp: 0, inventory: [], creatures: [], creaturesCaught: 0 },
    progress: { story: { chapter: 1, tableId: storyStart, complete: false }, unlockedTables: [storyStart], tableClears: {}, pendingEvents: [] },
    highScores: {},
    tableSaves: {},
  };
}

function newId(): string {
  return (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
}

// ---------------------------------------------------------------- validation

/**
 * Check a parsed save (e.g. an edited export) and fill in anything optional
 * that's missing. Returns the save, or a readable reason it can't be used.
 * Table saves are only checked for shape here; their state is checked against
 * the table when the run is loaded.
 */
export function normalizeGameSave(raw: unknown): GameSave | string {
  if (!raw || typeof raw !== "object") return "Not a save file (expected a JSON object).";
  const s = raw as Partial<GameSave>;
  if (s.format !== GAME_SAVE_FORMAT) return `Unsupported save format ${String(s.format)} (expected ${GAME_SAVE_FORMAT}).`;
  if (typeof s.id !== "string" || !s.id) return "Save is missing its id.";
  if (typeof s.playerName !== "string") return "Save is missing playerName.";
  const now = new Date().toISOString();
  const p = (s.player ?? {}) as Partial<GameSave["player"]>;
  const g = (s.progress ?? {}) as Partial<GameSave["progress"]>;
  const tableSaves: Record<string, TableSave> = {};
  for (const [id, t] of Object.entries(s.tableSaves ?? {})) {
    if (!t || typeof t !== "object" || !(t as TableSave).state) return `tableSaves.${id} has no state.`;
    tableSaves[id] = { ...(t as TableSave), tableId: id, effects: (t as TableSave).effects ?? [], history: (t as TableSave).history ?? [] };
  }
  return {
    format: GAME_SAVE_FORMAT,
    id: s.id,
    playerName: s.playerName,
    createdAt: s.createdAt ?? now,
    updatedAt: s.updatedAt ?? now,
    playTimeMs: finite(s.playTimeMs),
    player: {
      level: finite(p.level), xp: finite(p.xp),
      inventory: Array.isArray(p.inventory) ? p.inventory : [],
      creatures: Array.isArray(p.creatures) ? p.creatures : [],
      creaturesCaught: finite(p.creaturesCaught),
    },
    progress: {
      story: { chapter: finite(g.story?.chapter) || 1, tableId: g.story?.tableId ?? null, complete: g.story?.complete === true },
      unlockedTables: Array.isArray(g.unlockedTables) ? g.unlockedTables : [],
      tableClears: g.tableClears ?? {},
      pendingEvents: Array.isArray(g.pendingEvents) ? g.pendingEvents : [],
    },
    highScores: s.highScores ?? {},
    tableSaves,
  };
}
const finite = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// ---------------------------------------------------------------- high scores

export function rankFor(save: GameSave, tableId: string, score: number): number {
  if (score <= 0) return -1;
  const list = save.highScores[tableId] ?? [];
  const i = list.findIndex((e) => score > e.score);
  if (i >= 0) return i;
  return list.length < HIGH_SCORE_SLOTS ? list.length : -1;
}
/** Insert a score; returns its rank or -1. */
export function addScore(save: GameSave, tableId: string, entry: ScoreEntry): number {
  const rank = rankFor(save, tableId, entry.score);
  if (rank < 0) return -1;
  const list = (save.highScores[tableId] ??= []);
  list.splice(rank, 0, entry);
  list.length = Math.min(list.length, HIGH_SCORE_SLOTS);
  return rank;
}

// ------------------------------------------------------------------- storage

const KEY_INDEX = "pinball.saves.v1";
const KEY_LAST = "pinball.lastSave.v1";
const keyOf = (id: string) => `pinball.save.v1.${id}`;

export interface SaveSummary { id: string; playerName: string; updatedAt: string; playTimeMs: number; level: number }

export function listSaves(): SaveSummary[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY_INDEX) ?? "[]") as SaveSummary[];
    return Array.isArray(list) ? list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
  } catch {
    return [];
  }
}

export function loadGameSave(id: string): GameSave | string {
  const raw = localStorage.getItem(keyOf(id));
  if (!raw) return "This save no longer exists.";
  try {
    return normalizeGameSave(JSON.parse(raw));
  } catch (e) {
    return `This save is not valid JSON: ${(e as Error).message}`;
  }
}

/** Write a save. Returns an error message if storage refused it (e.g. full). */
export function writeGameSave(save: GameSave): string | null {
  save.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(keyOf(save.id), JSON.stringify(save));
    const index = listSaves().filter((s) => s.id !== save.id);
    index.push({ id: save.id, playerName: save.playerName, updatedAt: save.updatedAt, playTimeMs: save.playTimeMs, level: save.player.level });
    localStorage.setItem(KEY_INDEX, JSON.stringify(index));
    localStorage.setItem(KEY_LAST, save.id);
    return null;
  } catch (e) {
    return `Couldn't save: ${(e as Error).message}. Browser storage may be full; export saves you want to keep and delete old ones.`;
  }
}

export function deleteGameSave(id: string): void {
  try {
    localStorage.removeItem(keyOf(id));
    localStorage.setItem(KEY_INDEX, JSON.stringify(listSaves().filter((s) => s.id !== id)));
    if (localStorage.getItem(KEY_LAST) === id) localStorage.removeItem(KEY_LAST);
  } catch {
    // ignore
  }
}

/** The most recently played save, if any. */
export function lastSaveId(): string | undefined {
  const id = localStorage.getItem(KEY_LAST) ?? undefined;
  return id && listSaves().some((s) => s.id === id) ? id : listSaves()[0]?.id;
}

export function exportGameSave(save: GameSave): void {
  const blob = new Blob([JSON.stringify(save, null, 2)], { type: "application/json" });
  const safe = save.playerName.replace(/[^\w-]+/g, "_") || "save";
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `pinball-save-${safe}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000); // revoking at once can cancel the download
}

/** Ask the user for a JSON file; resolves with the parsed save or an error message. */
export function pickSaveFile(): Promise<GameSave | string> {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: ".json,application/json" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve("No file chosen.");
      try {
        resolve(normalizeGameSave(JSON.parse(await file.text())));
      } catch (e) {
        resolve(`Not valid JSON: ${(e as Error).message}`);
      }
    };
    input.click();
  });
}


/** "1 h 23 min" */
export function formatPlayTime(ms: number): string {
  const min = Math.floor(ms / 60000);
  if (min < 1) return `${Math.floor(ms / 1000)} s`;
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}
