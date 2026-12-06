import { Simulation, compileTable, type CompiledTable, type TableDef } from "@pinball/sim";
import { InputTrackReader } from "@pinball/replay";

/**
 * Separate-table mode: the host re-runs a remote player's table from the
 * input stream they send, a little behind real time, and checks the hashes
 * they report. A cross-player event is only forwarded once the host's copy
 * of the sender's table has produced it.
 */
export class TableVerifier {
  readonly sim: Simulation;
  private changes: number[] = [];
  private receivedThrough = -1;
  private readonly claimed = new Map<number, string>();
  readonly mismatches: { tick: number; claimed: string; actual: string }[] = [];

  constructor(table: TableDef | CompiledTable, seed: number) {
    this.sim = new Simulation("hash" in table ? table : compileTable(table), seed, 1);
  }

  /** Append a run-length chunk [tick, bits, ...] covering ticks fromTick..toTick. */
  addInputs(fromTick: number, toTick: number, changes: number[]): void {
    if (fromTick !== this.receivedThrough + 1) throw new Error(`gap in input stream: expected ${this.receivedThrough + 1}, got ${fromTick}`);
    this.changes.push(...changes);
    this.receivedThrough = toTick;
  }

  claimHash(tick: number, hash: string): void {
    this.claimed.set(tick, hash);
  }

  /** Simulate as far as received inputs allow. */
  catchUp(): void {
    // the reader rescans from the start each call: simple, fine for a scaffold
    const reader = new InputTrackReader(this.changes);
    for (let t = this.sim.tick; t <= this.receivedThrough; t++) {
      this.sim.step([reader.bitsAt(t)]);
      const claim = this.claimed.get(t);
      if (claim !== undefined) {
        const actual = this.sim.hash();
        if (claim !== actual) this.mismatches.push({ tick: t, claimed: claim, actual });
        this.claimed.delete(t);
      }
    }
  }
}
