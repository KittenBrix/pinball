import { compileTable, type CompiledTable, type TableDef } from "./table.ts";
import { createState, makeLayout, hashState, type Layout, H_TICK } from "./state.ts";
import { step, type SimEvent } from "./step.ts";
import type { TickInputs } from "./input.ts";

/**
 * Bump this whenever sim behaviour changes in any way. Replays record it and
 * only verify against the exact same build.
 * TODO: replace with a content hash of the bundled sim package at build time.
 */
export const SIM_BUILD_ID = "sim-0.2.0"; // 0.2: soft speed cap (overspeed drag)

/** Convenience wrapper: one table, one state buffer. */
export class Simulation {
  readonly table: CompiledTable;
  readonly layout: Layout;
  state: Int32Array;

  constructor(def: TableDef | CompiledTable, seed: number, playerCount: number) {
    this.table = "hash" in def ? def : compileTable(def);
    this.layout = makeLayout(this.table);
    this.state = createState(this.table, this.layout, seed, playerCount);
  }

  get tick(): number {
    return this.state[H_TICK]!;
  }

  step(inputs: TickInputs, events?: SimEvent[]): void {
    step(this.state, this.table, this.layout, inputs, events);
  }

  save(): Int32Array {
    return this.state.slice();
  }

  restore(snapshot: Int32Array): void {
    this.state.set(snapshot);
  }

  hash(): string {
    return hashState(this.state);
  }
}
