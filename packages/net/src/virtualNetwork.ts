import type { NetMessage, PeerId, Transport } from "./protocol.ts";

/**
 * In-memory network with per-peer latency and deterministic jitter, driven by
 * a virtual clock. Used by tests and for local "fake lag" testing in the client.
 */
export class VirtualNetwork {
  now = 0; // ms
  private queue: { at: number; seq: number; from: PeerId; to: PeerId; msg: NetMessage }[] = [];
  private handlers = new Map<PeerId, (from: PeerId, msg: NetMessage) => void>();
  private latency = new Map<PeerId, number>(); // one-way ms to/from this peer
  private down = new Set<PeerId>();
  private seq = 0;
  private rng = 12345;

  constructor(private readonly jitterMs = 0) {}

  join(id: PeerId, oneWayLatencyMs: number): Transport {
    this.latency.set(id, oneWayLatencyMs);
    const net = this;
    return {
      id,
      send(to, msg) { net.enqueue(id, to, msg); },
      onMessage(h) { net.handlers.set(id, h); },
    };
  }

  /** Simulate a peer vanishing (host migration tests). */
  disconnect(id: PeerId): void {
    this.down.add(id);
  }

  private enqueue(from: PeerId, to: PeerId, msg: NetMessage): void {
    if (this.down.has(from) || this.down.has(to)) return;
    this.rng = (Math.imul(this.rng, 1103515245) + 12345) | 0;
    const jitter = this.jitterMs ? ((this.rng >>> 8) % (this.jitterMs + 1)) : 0;
    const lat = from === to ? 0 : (this.latency.get(from) ?? 0) + (this.latency.get(to) ?? 0) + jitter;
    // structuredClone: receivers must never share arrays with senders
    this.queue.push({ at: this.now + lat, seq: this.seq++, from, to, msg: structuredClone(msg) });
  }

  /** Advance the clock and deliver everything due, in (time, send order). */
  advance(ms: number): void {
    this.now += ms;
    for (;;) {
      this.queue.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = this.queue[0];
      if (!next || next.at > this.now) break;
      this.queue.shift();
      if (this.down.has(next.to)) continue;
      this.handlers.get(next.to)?.(next.from, next.msg);
    }
  }
}
