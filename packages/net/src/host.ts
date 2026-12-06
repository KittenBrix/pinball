import type { NetMessage, PeerId, Transport } from "./protocol.ts";

export interface HostOptions {
  transport: Transport;
  /** Peer id for each player slot. */
  slots: PeerId[];
  /**
   * The host confirms tick T at the latest when its own clock reaches
   * T + deadlineTicks. Inputs arriving later are discarded and the player's
   * previous input is used instead: lagging on purpose gains nothing.
   */
  deadlineTicks: number;
  /** For host migration: continue from here. */
  startTick?: number;
  lastInputs?: number[];
  /** Slots whose players have left: their input is always 0. */
  absent?: number[];
}

/**
 * The room host's referee role. It does not simulate anything itself (its own
 * player runs a normal RollbackClient). It only decides the official input
 * for every tick and relays it, and compares state hashes to detect desyncs.
 */
export class HostArbiter {
  nextTick: number;
  readonly lastInputs: number[];
  readonly absent: Set<number>;
  lateInputs = 0;
  readonly desyncs: { tick: number; hashes: (string | undefined)[] }[] = [];

  private received = new Map<number, (number | undefined)[]>();
  private hashes = new Map<number, (string | undefined)[]>();

  constructor(private readonly o: HostOptions) {
    this.nextTick = o.startTick ?? 0;
    this.lastInputs = o.lastInputs?.slice() ?? new Array(o.slots.length).fill(0);
    this.absent = new Set(o.absent ?? []);
  }

  /** Feed every message the host's transport receives. */
  handle(_from: PeerId, msg: NetMessage): void {
    if (msg.t === "input") {
      if (msg.tick < this.nextTick) { this.lateInputs++; return; }
      let row = this.received.get(msg.tick);
      if (!row) { row = new Array(this.o.slots.length).fill(undefined); this.received.set(msg.tick, row); }
      row[msg.slot] = msg.bits;
    } else if (msg.t === "hash") {
      let row = this.hashes.get(msg.tick);
      if (!row) { row = new Array(this.o.slots.length).fill(undefined); this.hashes.set(msg.tick, row); }
      row[msg.slot] = msg.hash;
      const present = row.filter((h, s) => h !== undefined && !this.absent.has(s));
      if (present.length > 1 && present.some((h) => h !== present[0])) this.desyncs.push({ tick: msg.tick, hashes: row.slice() });
      if (row.every((h, s) => h !== undefined || this.absent.has(s))) this.hashes.delete(msg.tick);
    }
  }

  /** Call once per host tick with the host's current local tick. */
  update(hostTick: number): void {
    for (;;) {
      const t = this.nextTick;
      const row = this.received.get(t);
      const complete = row?.every((b, s) => b !== undefined || this.absent.has(s)) ?? this.o.slots.every((_, s) => this.absent.has(s));
      if (this.absent.size >= this.o.slots.length) return;
      if (!complete && hostTick < t + this.o.deadlineTicks) return;
      const inputs = this.o.slots.map((_, s) => (this.absent.has(s) ? 0 : row?.[s] ?? this.lastInputs[s]!));
      for (let s = 0; s < inputs.length; s++) this.lastInputs[s] = inputs[s]!;
      this.received.delete(t);
      this.nextTick = t + 1;
      const msg: NetMessage = { t: "confirm", tick: t, inputs };
      for (const peer of this.o.slots) this.o.transport.send(peer, msg);
    }
  }
}
