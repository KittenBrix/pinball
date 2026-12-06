import { Simulation, compileTable, type CompiledTable, type TableDef, type SimEvent } from "@pinball/sim";
import { ReplayRecorder, type Replay } from "@pinball/replay";
import type { NetMessage, PeerId, Transport } from "./protocol.ts";

export interface RollbackClientOptions {
  table: TableDef | CompiledTable;
  seed: number;
  playerCount: number;
  slot: number;
  transport: Transport;
  host: PeerId;
  /** Ticks between pressing a button and the tick it applies to. 1-2 hides most latency. */
  inputDelay: number;
  /** Max ticks we may run ahead of the last confirmed tick before stalling. */
  maxRollback: number;
  /** Send a confirmed-state hash every N confirmed ticks (0 = never). */
  hashEvery?: number;
  record?: boolean;
}

/**
 * One player's view of a shared table.
 *
 *  confirmed: state after all ticks the host has confirmed. Never wrong.
 *  predicted: confirmed + re-simulation of the not-yet-confirmed ticks, using
 *             my own real inputs and everyone else's last confirmed input.
 *
 * Every tick the prediction is rebuilt from the confirmed state. That is the
 * simplest correct rollback; the state is a small typed array, so re-running
 * up to `maxRollback` ticks per frame is cheap. (Optimisation for later: only
 * rebuild when a confirmation differs from what was predicted.)
 */
export class RollbackClient {
  readonly confirmed: Simulation;
  readonly predicted: Simulation;
  confirmedTick = -1; // last confirmed tick that has been simulated
  localTick = 0; // next tick to predict
  host: PeerId;
  lastConfirmedInputs: number[];
  stalls = 0;
  readonly confirmLog: number[][] = []; // confirmed inputs, needed for host migration and replays

  private readonly myInputs = new Map<number, number>();
  private readonly pending = new Map<number, number[]>();
  private readonly recorder?: ReplayRecorder;
  private readonly table: CompiledTable;

  constructor(private readonly o: RollbackClientOptions) {
    this.table = "hash" in o.table ? o.table : compileTable(o.table);
    this.confirmed = new Simulation(this.table, o.seed, o.playerCount);
    this.predicted = new Simulation(this.table, o.seed, o.playerCount);
    this.host = o.host;
    this.lastConfirmedInputs = new Array(o.playerCount).fill(0);
    if (o.record) this.recorder = new ReplayRecorder({ table: this.table, seed: o.seed, playerCount: o.playerCount });
  }

  get slot(): number {
    return this.o.slot;
  }

  /** Feed every message this peer's transport receives (apart from ones meant for a HostArbiter). */
  handle(_from: PeerId, msg: NetMessage): void {
    if (msg.t !== "confirm" || msg.tick <= this.confirmedTick) return;
    this.pending.set(msg.tick, msg.inputs);
    while (this.pending.has(this.confirmedTick + 1)) {
      const t = this.confirmedTick + 1;
      const inputs = this.pending.get(t)!;
      this.pending.delete(t);
      this.confirmed.step(inputs);
      this.recorder?.record(t, inputs, this.confirmed);
      this.confirmLog.push(inputs);
      this.lastConfirmedInputs = inputs.slice();
      this.confirmedTick = t;
      this.myInputs.delete(t);
      const every = this.o.hashEvery ?? 60;
      if (every > 0 && (t + 1) % every === 0) {
        this.o.transport.send(this.host, { t: "hash", slot: this.o.slot, tick: t, hash: this.confirmed.hash() });
      }
    }
  }

  /**
   * Call once per local tick with the buttons held now.
   * Returns false (and does not advance) if we are too far ahead of the host.
   */
  advance(bits: number, events?: SimEvent[]): boolean {
    if (this.localTick - (this.confirmedTick + 1) >= this.o.maxRollback) {
      this.stalls++;
      this.rebuild();
      return false;
    }
    const applyTick = this.localTick + this.o.inputDelay;
    this.myInputs.set(applyTick, bits);
    this.o.transport.send(this.host, { t: "input", slot: this.o.slot, tick: applyTick, bits });
    this.localTick++;
    this.rebuild(events);
    return true;
  }

  /** Host migration: point at a new host and re-send everything it has not confirmed yet. */
  setHost(newHost: PeerId): void {
    this.host = newHost;
    for (const [tick, bits] of [...this.myInputs].sort((a, b) => a[0] - b[0])) {
      if (tick > this.confirmedTick) this.o.transport.send(newHost, { t: "input", slot: this.o.slot, tick, bits });
    }
  }

  replay(): Replay | undefined {
    return this.recorder?.finish(this.confirmed);
  }

  private rebuild(events?: SimEvent[]): void {
    this.predicted.restore(this.confirmed.state);
    const row = this.lastConfirmedInputs.slice();
    let mine = row[this.o.slot]!;
    for (let t = this.confirmedTick + 1; t < this.localTick; t++) {
      mine = this.myInputs.get(t) ?? mine;
      row[this.o.slot] = mine;
      // only report events for the newest tick, so sounds/effects fire once
      this.predicted.step(row, t === this.localTick - 1 ? events : undefined);
    }
  }
}
