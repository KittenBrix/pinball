/**
 * Wire messages. JSON for now; switch to a compact binary encoding once the
 * protocol settles (inputs are a few bits each, so packets can be tiny).
 */
export type PeerId = string;

export type NetMessage =
  /** client -> host: my input for a future tick (sent `inputDelay` ticks ahead). */
  | { t: "input"; slot: number; tick: number; bits: number }
  /** host -> all: the official inputs for a tick. Everyone simulates exactly these. */
  | { t: "confirm"; tick: number; inputs: number[] }
  /** client -> host: hash of my CONFIRMED state after `tick`, for desync detection. */
  | { t: "hash"; slot: number; tick: number; hash: string }
  /** separate-table mode, client -> host: my inputs, run-length encoded, from `fromTick`. */
  | { t: "stream"; slot: number; fromTick: number; toTick: number; changes: number[] }
  /** separate-table mode, host -> all: a cross-player event, applied at `applyTick` on the target table. */
  | { t: "event"; from: number; to: number; applyTick: number; kind: string; value: number };

export interface Transport {
  readonly id: PeerId;
  send(to: PeerId, msg: NetMessage): void;
  onMessage(handler: (from: PeerId, msg: NetMessage) => void): void;
}
