/**
 * Replay format. A replay = everything needed to re-run a match bit-for-bit:
 * sim build, table, seed, starting loadouts, and every input change.
 *
 * It proves "this run is valid given its seed and starting loadout". It does
 * not prove the loadout itself was earned (by design).
 */
import {
  Simulation, SIM_BUILD_ID, compileTable, MAX_PLAYERS, PLAYER_STRIDE, P_SCORE, P_XP, P_LEVEL,
  decodeSnapshot, SnapshotError, type TableDef, type CompiledTable, type SimSnapshot,
} from "@pinball/sim";

export const REPLAY_FORMAT = 1;

/** RPG state a player brings into the run. Not yet consumed by the sim: wire it in when devices get stats. */
export interface PlayerLoadout {
  name: string;
  level: number;
  [key: string]: unknown;
}

export interface Replay {
  format: number;
  simBuildId: string;
  tableId: string;
  tableHash: string;
  seed: number;
  playerCount: number;
  loadouts: PlayerLoadout[];
  /** Per player: flat [tick, bits, tick, bits, ...], an entry only when the bits change. */
  inputs: number[][];
  checkpointEvery: number;
  /** [tick, stateHash] taken AFTER stepping `tick`. */
  checkpoints: [number, string][];
  final: { tick: number; hash: string; scores: number[]; xp: number[]; levels: number[] };
  /**
   * Where the run starts. Absent: a fresh table from `seed` at tick 0. Present:
   * this exact state (e.g. a save that was edited by hand); input ticks and
   * checkpoints continue from start.tick.
   */
  start?: SimSnapshot;
  meta?: Record<string, unknown>;
}

// ------------------------------------------------------------ input tracks

/** Run-length input encoder for one player. */
export class InputTrackWriter {
  readonly data: number[];
  private last = 0;
  /** Continue an existing track. */
  constructor(data: number[] = []) {
    this.data = data.slice();
    if (this.data.length >= 2) this.last = this.data[this.data.length - 1]!;
  }
  push(tick: number, bits: number): void {
    if (bits !== this.last) {
      this.data.push(tick, bits);
      this.last = bits;
    }
  }
}

/** Sequential decoder: call bitsAt with non-decreasing ticks. */
export class InputTrackReader {
  private i = 0;
  private cur = 0;
  constructor(private readonly data: number[]) {}
  bitsAt(tick: number): number {
    while (this.i < this.data.length && this.data[this.i]! <= tick) {
      this.cur = this.data[this.i + 1]!;
      this.i += 2;
    }
    return this.cur;
  }
}

// ---------------------------------------------------------------- recorder

export interface RecorderOptions {
  table: CompiledTable;
  seed: number;
  playerCount: number;
  loadouts?: PlayerLoadout[];
  checkpointEvery?: number;
  meta?: Record<string, unknown>;
  /** the run starts from this state instead of a fresh table */
  start?: SimSnapshot;
  /** continue recording after these inputs/checkpoints (a resumed save) */
  history?: { inputs: number[][]; checkpoints: [number, string][] };
}

/** Records a run. Call `record(tick, inputs, state)` after each sim step. */
export class ReplayRecorder {
  private readonly tracks: InputTrackWriter[];
  private readonly checkpoints: [number, string][];
  private readonly every: number;

  constructor(private readonly opts: RecorderOptions) {
    this.tracks = Array.from({ length: opts.playerCount }, (_, p) => new InputTrackWriter(opts.history?.inputs[p]));
    this.checkpoints = opts.history?.checkpoints.map(([t, h]) => [t, h] as [number, string]) ?? [];
    this.every = opts.checkpointEvery ?? 60;
  }

  /** `tick` is the tick that was just stepped with `inputs`; `sim` is the state after it. */
  record(tick: number, inputs: ArrayLike<number>, sim: Simulation): void {
    for (let p = 0; p < this.tracks.length; p++) this.tracks[p]!.push(tick, (inputs[p] ?? 0) | 0);
    if ((tick + 1) % this.every === 0) this.checkpoints.push([tick, sim.hash()]);
  }

  finish(sim: Simulation): Replay {
    const { table, seed, playerCount } = this.opts;
    const L = sim.layout;
    const stat = (f: number) => Array.from({ length: playerCount }, (_, p) => sim.state[L.players + p * PLAYER_STRIDE + f]!);
    return {
      format: REPLAY_FORMAT,
      simBuildId: SIM_BUILD_ID,
      tableId: table.def.id,
      tableHash: table.hash,
      seed,
      playerCount,
      loadouts: this.opts.loadouts ?? Array.from({ length: playerCount }, (_, p) => ({ name: `P${p + 1}`, level: 0 })),
      inputs: this.tracks.map((t) => t.data.slice()),
      checkpointEvery: this.every,
      checkpoints: this.checkpoints.slice(),
      final: { tick: sim.tick - 1, hash: sim.hash(), scores: stat(P_SCORE), xp: stat(P_XP), levels: stat(P_LEVEL) },
      ...(this.opts.start ? { start: this.opts.start } : {}),
      meta: this.opts.meta,
    };
  }
}

// ---------------------------------------------------------------- verifier

export type VerifyResult =
  | { ok: true; ticks: number; finalHash: string; scores: number[] }
  | {
      ok: false;
      reason: "format" | "sim-build" | "unknown-table" | "table-hash" | "players" | "start" | "checkpoint" | "final";
      message: string;
      /** For checkpoint failures: the last tick known good and the first tick known bad. */
      lastGoodTick?: number;
      firstBadTick?: number;
    };

export function verifyReplay(replay: Replay, tables: Record<string, TableDef>): VerifyResult {
  if (replay.format !== REPLAY_FORMAT) return { ok: false, reason: "format", message: `unsupported format ${replay.format}` };
  if (replay.simBuildId !== SIM_BUILD_ID) {
    return { ok: false, reason: "sim-build", message: `replay needs sim build ${replay.simBuildId}, this verifier is ${SIM_BUILD_ID}` };
  }
  const def = tables[replay.tableId];
  if (!def) return { ok: false, reason: "unknown-table", message: `unknown table ${replay.tableId}` };
  const table = compileTable(def);
  if (table.hash !== replay.tableHash) {
    return { ok: false, reason: "table-hash", message: `table ${replay.tableId} hash ${table.hash} != replay ${replay.tableHash}` };
  }
  if (replay.playerCount < 1 || replay.playerCount > MAX_PLAYERS || replay.inputs.length !== replay.playerCount) {
    return { ok: false, reason: "players", message: "bad player count" };
  }

  const sim = new Simulation(table, replay.seed, replay.playerCount);
  if (replay.start) {
    try {
      sim.state = decodeSnapshot(replay.start, table, sim.layout);
    } catch (e) {
      if (e instanceof SnapshotError) return { ok: false, reason: "start", message: `start state: ${e.message}` };
      throw e;
    }
  }
  const readers = replay.inputs.map((d) => new InputTrackReader(d));
  const row = new Array<number>(replay.playerCount).fill(0);
  let ci = 0;
  const first = sim.tick;
  let lastGood = first - 1;
  for (let tick = first; tick <= replay.final.tick; tick++) {
    for (let p = 0; p < readers.length; p++) row[p] = readers[p]!.bitsAt(tick);
    sim.step(row);
    const cp = replay.checkpoints[ci];
    if (cp && cp[0] === tick) {
      if (cp[1] !== sim.hash()) {
        return {
          ok: false, reason: "checkpoint", lastGoodTick: lastGood, firstBadTick: tick,
          message: `state diverged between tick ${lastGood} and ${tick} (expected ${cp[1]}, got ${sim.hash()})`,
        };
      }
      lastGood = tick;
      ci++;
    }
  }
  if (sim.hash() !== replay.final.hash) {
    return { ok: false, reason: "final", lastGoodTick: lastGood, message: `final hash ${sim.hash()} != ${replay.final.hash}` };
  }
  const L = sim.layout;
  const scores = Array.from({ length: replay.playerCount }, (_, p) => sim.state[L.players + p * PLAYER_STRIDE + P_SCORE]!);
  if (scores.some((s, p) => s !== replay.final.scores[p])) {
    return { ok: false, reason: "final", message: `claimed scores ${replay.final.scores} != simulated ${scores}` };
  }
  return { ok: true, ticks: replay.final.tick + 1 - first, finalHash: sim.hash(), scores };
}
