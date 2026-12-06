/**
 * How tables connect: clear conditions, unlocks, story order and event tables.
 *
 * PLACEHOLDER VALUES: tables have no objectives yet, so "clear" is reaching a
 * score. Change the rules here; the save format doesn't depend on them.
 *
 *   clearScore  reaching it in a run clears the table (once per run)
 *   unlocks     tables added to the save's unlocked list on clear
 *   storyNext   the story moves on to this table when this one is cleared
 *               (a story table with no storyNext completes the story)
 *   events      reaching a player level in a run queues an event table
 *   event       true: only playable from a pending event (consumed when that run ends)
 */
import { xpForLevel } from "@pinball/sim";
import type { GameSave, TableSave } from "./saves.ts";

export interface TableRules {
  clearScore: number;
  unlocks?: string[];
  storyNext?: string;
  events?: { atLevel: number; tableId: string; reason: string }[];
  event?: boolean;
}

export const STORY_START = "demo-01";

export const TABLE_RULES: Record<string, TableRules> = {
  "demo-01": { clearScore: 2000, unlocks: ["tall-01"], storyNext: "tall-01", events: [{ atLevel: 2, tableId: "wide-01", reason: "Reached level 2 on demo-01" }] },
  "tall-01": { clearScore: 4000, unlocks: ["giant-01"], storyNext: "giant-01" },
  "giant-01": { clearScore: 6000 },
  "wide-01": { clearScore: 3000, event: true },
};

export const rulesFor = (tableId: string): TableRules => TABLE_RULES[tableId] ?? { clearScore: Number.POSITIVE_INFINITY };

/** Tables the player can pick freely (unlocked, not event-only). */
export function playableTables(save: GameSave, allTables: string[]): string[] {
  return allTables.filter((id) => save.progress.unlockedTables.includes(id) && !rulesFor(id).event);
}

export interface ClearResult { unlocked: string[]; storyNext?: string; storyComplete: boolean }

/** Call when a run's score changes. Marks the clear once per run; returns what it unlocked, or null. */
export function checkClear(save: GameSave, run: TableSave | { tableId: string; kind: TableSave["kind"]; cleared: boolean }, score: number): ClearResult | null {
  const rules = rulesFor(run.tableId);
  if (run.cleared || score < rules.clearScore) return null;
  run.cleared = true;
  const now = new Date().toISOString();
  const c = save.progress.tableClears[run.tableId];
  save.progress.tableClears[run.tableId] = c
    ? { ...c, clears: c.clears + 1, lastClearedAt: now, bestScore: Math.max(c.bestScore, score) }
    : { clears: 1, firstClearedAt: now, lastClearedAt: now, bestScore: score };
  const unlocked = (rules.unlocks ?? []).filter((t) => !save.progress.unlockedTables.includes(t));
  save.progress.unlockedTables.push(...unlocked);
  const story = save.progress.story;
  const result: ClearResult = { unlocked, storyComplete: false };
  if (story.tableId === run.tableId && !story.complete) {
    if (rules.storyNext) {
      story.tableId = rules.storyNext;
      story.chapter++;
      if (!save.progress.unlockedTables.includes(rules.storyNext)) save.progress.unlockedTables.push(rules.storyNext);
      result.storyNext = rules.storyNext;
    } else {
      story.complete = true;
      result.storyComplete = true;
    }
  }
  return result;
}

/** Call on a level-up during a run. Returns event tables newly queued. */
export function checkEvents(save: GameSave, tableId: string, level: number): string[] {
  const queued: string[] = [];
  for (const ev of rulesFor(tableId).events ?? []) {
    if (level < ev.atLevel) continue;
    if (save.progress.pendingEvents.some((p) => p.tableId === ev.tableId)) continue;
    save.progress.pendingEvents.push({ tableId: ev.tableId, fromTableId: tableId, triggeredAt: new Date().toISOString(), reason: ev.reason });
    queued.push(ev.tableId);
  }
  return queued;
}

/** Call when a run ends (game over). Credits XP to the player and consumes the event, if it was one. */
export function finishRun(save: GameSave, tableId: string, kind: TableSave["kind"], score: number, runXp: number): void {
  const c = save.progress.tableClears[tableId];
  if (c) c.bestScore = Math.max(c.bestScore, score);
  if (kind === "event") save.progress.pendingEvents = save.progress.pendingEvents.filter((p) => p.tableId !== tableId);
  save.player.xp += Math.max(0, runXp);
  while (save.player.xp >= xpForLevel(save.player.level + 1)) save.player.level++;
  delete save.tableSaves[tableId];
}
