/**
 * One run on one table, plus the rules the sim itself doesn't know about.
 *
 *   game  balls-per-game limit, one ball in play at a time, game over;
 *         belongs to a game save (table save, clears, story, high scores)
 *   free  free play: unlimited balls, launch any time (multiball), nothing saved
 *
 * The rules only ever mask the player's input bits (launch is ignored while a
 * ball is in play or none are left), and the masked bits are what gets
 * recorded, so every run stays a valid replay.
 *
 * A run is saved as its full state (TableSave.state), so loading is instant.
 * Its replay history is a list of segments: a resumed save continues the last
 * segment; a save whose state was edited (or whose table / sim changed) starts
 * a new segment from the loaded state, so the history stays verifiable piece
 * by piece.
 */
import {
  Simulation, compileTable, IN_LAUNCH, BALL_STRIDE, B_ACTIVE, P_SCORE, P_XP, P_LEVEL,
  SIM_BUILD_ID, encodeSnapshot, decodeSnapshot, SnapshotError,
  type SimEvent, type TableDef, type CompiledTable, type SimSnapshot,
} from "@pinball/sim";
import { ReplayRecorder, type Replay } from "@pinball/replay";
import { TABLE_SAVE_FORMAT, type TableSave, type RunEffect } from "./saves.ts";

export type GameMode = "game" | "free";

interface RunInit {
  kind?: TableSave["kind"];
  ballsUsed?: number;
  cleared?: boolean;
  effects?: RunEffect[];
  createdAt?: string;
  playTimeMs?: number;
  /** finished replay segments */
  history?: Replay[];
  /** state to start from (a loaded save) */
  state?: Int32Array;
  /** continue this segment's recording */
  continueSegment?: Replay;
  /** start a new segment from this snapshot */
  startSnapshot?: SimSnapshot;
}

export class GameSession {
  readonly sim: Simulation;
  readonly table: CompiledTable;
  readonly kind: TableSave["kind"];
  private recorder: ReplayRecorder;
  private history: Replay[];
  /** balls launched so far (game mode) */
  ballsUsed: number;
  gameOver = false;
  /** clear score reached in this run */
  cleared: boolean;
  effects: RunEffect[];
  readonly createdAt: string;
  playTimeMs: number;

  constructor(readonly def: TableDef, readonly mode: GameMode, readonly seed: number, readonly ballsPerGame = 3, init: RunInit = {}) {
    this.table = compileTable(def);
    this.sim = new Simulation(this.table, seed, 1);
    if (init.state) this.sim.state = init.state;
    this.kind = init.kind ?? "table";
    this.ballsUsed = init.ballsUsed ?? 0;
    this.cleared = init.cleared ?? false;
    this.effects = init.effects ?? [];
    this.createdAt = init.createdAt ?? new Date().toISOString();
    this.playTimeMs = init.playTimeMs ?? 0;
    this.history = init.history ?? [];
    const seg = init.continueSegment;
    this.recorder = new ReplayRecorder({
      table: this.table, seed, playerCount: 1, meta: { mode, ballsPerGame },
      start: seg ? seg.start : init.startSnapshot,
      history: seg ? { inputs: seg.inputs, checkpoints: seg.checkpoints } : undefined,
    });
    if (mode === "game" && this.ballsUsed >= ballsPerGame && !this.ballInPlay()) this.gameOver = true;
  }

  get tick(): number { return this.sim.tick; }
  private stat(f: number): number { return this.sim.state[this.sim.layout.players + f]!; }
  get score(): number { return this.stat(P_SCORE); }
  get xp(): number { return this.stat(P_XP); }
  get level(): number { return this.stat(P_LEVEL); }
  get ballsLeft(): number { return Math.max(0, this.ballsPerGame - this.ballsUsed); }

  ballInPlay(): boolean {
    const L = this.sim.layout;
    for (let b = 0; b < L.maxBalls; b++) if (this.sim.state[L.balls + b * BALL_STRIDE + B_ACTIVE]) return true;
    return false;
  }

  /** Can the player launch right now? */
  canLaunch(): boolean {
    if (this.mode === "free") return true;
    return !this.gameOver && !this.ballInPlay() && this.ballsUsed < this.ballsPerGame;
  }

  /** Advance one tick. Returns what happened to the run this tick. */
  step(input: number, events: SimEvent[]): "ok" | "ballLost" | "gameOver" {
    if (this.gameOver) return "gameOver";
    let bits = input | 0;
    if (!this.canLaunch()) bits &= ~IN_LAUNCH;
    const hadBall = this.ballInPlay();
    const tick = this.sim.tick;
    const start = events.length;
    this.sim.step([bits], events);
    this.recorder.record(tick, [bits], this.sim);
    for (const e of this.effects) if (e.ticksLeft > 0) e.ticksLeft--;
    if (this.mode === "free") return "ok";
    for (let i = start; i < events.length; i++) if (events[i]!.type === "launch") this.ballsUsed++;
    if (hadBall && !this.ballInPlay()) {
      if (this.ballsUsed >= this.ballsPerGame) { this.gameOver = true; return "gameOver"; }
      return "ballLost";
    }
    return "ok";
  }

  /** The replay segment being recorded now. */
  replay(): Replay {
    return this.recorder.finish(this.sim);
  }

  /** All replay segments, oldest first, including the current one. */
  replayHistory(): Replay[] {
    return [...this.history, this.replay()];
  }

  toTableSave(): TableSave {
    const now = new Date().toISOString();
    return {
      format: TABLE_SAVE_FORMAT, tableId: this.def.id, kind: this.kind, createdAt: this.createdAt, updatedAt: now,
      playTimeMs: Math.round(this.playTimeMs), seed: this.seed,
      rules: { ballsPerGame: this.ballsPerGame, ballsUsed: this.ballsUsed },
      effects: this.effects.map((e) => ({ ...e })),
      cleared: this.cleared,
      state: encodeSnapshot(this.sim.state, this.sim.layout),
      stateHash: this.sim.hash(),
      build: { simBuildId: SIM_BUILD_ID, tableHash: this.table.hash },
      history: this.replayHistory(),
    };
  }

  /**
   * Restore a run from its table save. Returns the session plus notes about
   * anything that started a new replay segment, or an error message.
   */
  static fromTableSave(ts: TableSave, tables: Record<string, TableDef>): { session: GameSession; notes: string[] } | string {
    const def = tables[ts.tableId];
    if (!def) return `The table "${ts.tableId}" doesn't exist in this version.`;
    const table = compileTable(def);
    const probe = new Simulation(table, ts.seed || 1, 1);
    let state: Int32Array;
    try {
      state = decodeSnapshot(ts.state, table, probe.layout);
    } catch (e) {
      if (e instanceof SnapshotError) return `The saved state doesn't fit table "${ts.tableId}": ${e.message}`;
      throw e;
    }
    probe.state = state;
    const hash = probe.hash();
    const history = Array.isArray(ts.history) ? ts.history : [];
    const last = history[history.length - 1];
    const notes: string[] = [];
    if (ts.stateHash !== hash) notes.push("the saved state was edited");
    if (ts.build?.simBuildId !== SIM_BUILD_ID) notes.push("the physics engine changed since it was saved");
    if (ts.build?.tableHash !== table.hash) notes.push(`table "${ts.tableId}" changed since it was saved`);
    if (!last || last.final.hash !== hash) { if (!notes.length) notes.push("the replay history doesn't end at this state"); }
    const continuous = notes.length === 0;
    const session = new GameSession(def, "game", ts.seed || 1, ts.rules?.ballsPerGame ?? 3, {
      kind: ts.kind ?? "table", ballsUsed: ts.rules?.ballsUsed ?? 0, cleared: ts.cleared === true,
      effects: Array.isArray(ts.effects) ? ts.effects : [], createdAt: ts.createdAt, playTimeMs: ts.playTimeMs ?? 0,
      state,
      history: continuous ? history.slice(0, -1) : history,
      continueSegment: continuous ? last : undefined,
      startSnapshot: continuous ? undefined : encodeSnapshot(state, probe.layout),
    });
    return { session, notes };
  }
}
