import { describe, it, expect } from "vitest";
import { IN_LAUNCH, IN_LEFT, BALL_STRIDE, B_ACTIVE, type SimEvent } from "@pinball/sim";
import { TABLES } from "@pinball/tables";
import { verifyReplay } from "@pinball/replay";
import { GameSession } from "./game.ts";
import { newGameSave, normalizeGameSave, addScore, rankFor, type TableSave } from "./saves.ts";
import { checkClear, checkEvents, finishRun, playableTables, STORY_START, TABLE_RULES } from "./progression.ts";

const DEMO = TABLES["demo-01"]!;
const events: SimEvent[] = [];
const viaJson = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** Launch every 120 ticks, flip a little; returns what step() reported. */
function play(s: GameSession, maxTicks: number, until?: (r: string) => boolean): string[] {
  const out: string[] = [];
  for (let t = 0; t < maxTicks; t++) {
    const r = s.step(t % 120 === 0 ? IN_LAUNCH : t % 37 < 5 ? IN_LEFT : 0, events);
    events.length = 0;
    if (r !== "ok") out.push(r);
    if (until?.(r)) break;
  }
  return out;
}
const restore = (ts: TableSave) => {
  const r = GameSession.fromTableSave(viaJson(ts), TABLES);
  if (typeof r === "string") throw new Error(r);
  return r;
};

describe("game session rules", () => {
  it("one ball at a time: launch is ignored while a ball is in play", () => {
    const s = new GameSession(DEMO, "game", 7, 3);
    s.step(IN_LAUNCH, events); events.length = 0;
    s.step(0, events); s.step(IN_LAUNCH, events); events.length = 0;
    expect(s.ballsUsed).toBe(1);
  });

  it("loses balls, ends after ballsPerGame, then ignores input", () => {
    const s = new GameSession(DEMO, "game", 11, 2);
    const results = play(s, 60 * 60 * 10, (r) => r === "gameOver");
    expect(results.filter((r) => r === "ballLost")).toHaveLength(1);
    expect(results.at(-1)).toBe("gameOver");
    const tick = s.tick;
    expect(s.step(IN_LAUNCH, events)).toBe("gameOver");
    expect(s.tick).toBe(tick);
  });

  it("free play allows multiball", () => {
    const s = new GameSession(DEMO, "free", 3);
    for (let t = 0; t < 200; t++) { s.step(t % 40 === 0 ? IN_LAUNCH : 0, events); events.length = 0; }
    const L = s.sim.layout;
    let active = 0;
    for (let b = 0; b < L.maxBalls; b++) if (s.sim.state[L.balls + b * BALL_STRIDE + B_ACTIVE]) active++;
    expect(active).toBeGreaterThan(1);
  });
});

describe("table saves", () => {
  it("restore the exact state directly and keep recording the same replay segment", () => {
    const s = new GameSession(DEMO, "game", 99, 3);
    play(s, 60 * 40);
    const { session: r, notes } = restore(s.toTableSave());
    expect(notes).toEqual([]);
    expect(r.sim.hash()).toBe(s.sim.hash());
    expect(r.ballsUsed).toBe(s.ballsUsed);
    play(s, 600); play(r, 600);
    expect(r.sim.hash()).toBe(s.sim.hash());
    expect(r.replayHistory()).toHaveLength(1);
    expect(JSON.stringify(r.replay())).toBe(JSON.stringify(s.replay()));
    expect(verifyReplay(r.replay(), TABLES).ok).toBe(true);
  });

  it("an edited state loads as edited, starts a new replay segment, and every segment verifies", () => {
    const s = new GameSession(DEMO, "game", 5, 3);
    play(s, 60 * 20);
    const ts = s.toTableSave();
    // hand edit: put a ball mid-table moving fast up-left, as a tester would
    Object.assign(ts.state.balls[0]!, { active: true, x: 300, y: 600, vx: -1200, vy: -2200, layer: 0 });
    const { session: r, notes } = restore(ts);
    expect(notes).toContain("the saved state was edited");
    const b = r.toTableSave().state.balls[0]!;
    // hand-typed values snap to the sim's resolution (velocity steps of ~0.004 mm/s)
    [[b.x, 300], [b.y, 600], [b.vx, -1200], [b.vy, -2200]].forEach(([got, want]) => expect(got).toBeCloseTo(want!, 2));
    play(r, 60 * 10);
    const segs = r.replayHistory();
    expect(segs).toHaveLength(2);
    expect(segs[1]!.start).toBeDefined();
    for (const seg of segs) expect(verifyReplay(viaJson(seg), TABLES).ok).toBe(true);
  });

  it("refuse states that don't fit the table, with a readable reason", () => {
    const s = new GameSession(DEMO, "game", 5, 3);
    play(s, 60);
    const ts = s.toTableSave();
    expect(GameSession.fromTableSave({ ...ts, tableId: "nope" }, TABLES)).toMatch(/doesn't exist/);
    expect(GameSession.fromTableSave({ ...ts, state: { ...ts.state, flippers: [] } }, TABLES)).toMatch(/flippers has 0 entries/);
  });

  it("note engine / table changes and start a new segment", () => {
    const s = new GameSession(DEMO, "game", 5, 3);
    play(s, 60);
    const ts = s.toTableSave();
    const r1 = restore({ ...ts, build: { ...ts.build, simBuildId: "sim-0.0.1" } });
    expect(r1.notes.join()).toMatch(/physics engine changed/);
    expect(r1.session.replayHistory()).toHaveLength(2);
  });

  it("balls used and effects are part of the save and editable", () => {
    const s = new GameSession(DEMO, "game", 5, 3);
    const ts = s.toTableSave();
    ts.rules.ballsUsed = 2;
    ts.effects.push({ id: "fx1", kind: "test-boost", ticksLeft: 120 });
    const { session: r } = restore(ts);
    expect(r.ballsUsed).toBe(2);
    play(r, 30);
    expect(r.toTableSave().effects[0]!.ticksLeft).toBe(90);
  });
});

describe("game saves and progression", () => {
  it("a game save with table saves survives JSON and normalizes", () => {
    const g = newGameSave("Tester", STORY_START);
    const s = new GameSession(DEMO, "game", 5, 3);
    play(s, 120);
    g.tableSaves[DEMO.id] = s.toTableSave();
    g.player.creatures.push({ id: "c1", species: "glimmerfin", level: 3, xp: 40, caughtOn: "demo-01" });
    const back = normalizeGameSave(viaJson(g));
    expect(typeof back).not.toBe("string");
    expect(viaJson(back)).toEqual(viaJson(g));
    expect(normalizeGameSave({ ...g, format: 7 })).toMatch(/format/);
    expect(normalizeGameSave("hi")).toMatch(/Not a save/);
  });

  it("missing optional fields get defaults", () => {
    const g = newGameSave("Old", STORY_START) as Partial<ReturnType<typeof newGameSave>>;
    delete g.highScores; delete (g.player as Partial<NonNullable<typeof g.player>>).inventory;
    const back = normalizeGameSave(viaJson(g));
    if (typeof back === "string") throw new Error(back);
    expect(back.highScores).toEqual({});
    expect(back.player.inventory).toEqual([]);
  });

  it("clearing the story table unlocks and advances the story, once per run", () => {
    const g = newGameSave("P", STORY_START);
    const run = { tableId: STORY_START, kind: "story" as const, cleared: false };
    expect(checkClear(g, run, 10)).toBeNull();
    const res = checkClear(g, run, TABLE_RULES[STORY_START]!.clearScore)!;
    expect(res.storyNext).toBe(TABLE_RULES[STORY_START]!.storyNext);
    expect(g.progress.story.tableId).toBe(res.storyNext);
    expect(g.progress.story.chapter).toBe(2);
    expect(g.progress.tableClears[STORY_START]!.clears).toBe(1);
    expect(playableTables(g, Object.keys(TABLES))).toContain(res.storyNext);
    expect(checkClear(g, run, 99999)).toBeNull(); // already cleared this run
  });

  it("level-ups queue event tables once; finishing the event run consumes it", () => {
    const g = newGameSave("P", STORY_START);
    const ev = TABLE_RULES[STORY_START]!.events![0]!;
    expect(checkEvents(g, STORY_START, ev.atLevel - 1)).toEqual([]);
    expect(checkEvents(g, STORY_START, ev.atLevel)).toEqual([ev.tableId]);
    expect(checkEvents(g, STORY_START, ev.atLevel + 1)).toEqual([]);
    expect(playableTables(g, Object.keys(TABLES))).not.toContain(ev.tableId); // event-only
    g.tableSaves[ev.tableId] = {} as TableSave;
    finishRun(g, ev.tableId, "event", 500, 250);
    expect(g.progress.pendingEvents).toEqual([]);
    expect(g.tableSaves[ev.tableId]).toBeUndefined();
    expect(g.player.xp).toBe(250);
    expect(g.player.level).toBe(1);
  });

  it("high scores are per save", () => {
    const g = newGameSave("P", STORY_START);
    expect(rankFor(g, "demo-01", 0)).toBe(-1);
    expect(addScore(g, "demo-01", { name: "P", score: 100, date: "" })).toBe(0);
    expect(addScore(g, "demo-01", { name: "P", score: 300, date: "" })).toBe(0);
    expect(g.highScores["demo-01"]!.map((e) => e.score)).toEqual([300, 100]);
  });
});
