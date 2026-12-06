import { describe, it, expect } from "vitest";
import { testTable, compileTable, nextRng, IN_LAUNCH, IN_LEFT, IN_RIGHT, IN_SPECIAL, Simulation } from "@pinball/sim";
import { verifyReplay, InputTrackWriter } from "@pinball/replay";
import { VirtualNetwork } from "./virtualNetwork.ts";
import { HostArbiter } from "./host.ts";
import { RollbackClient } from "./rollbackClient.ts";
import { TableVerifier } from "./tableVerifier.ts";

const TICK_MS = 1000 / 60;
const table = compileTable(testTable);

function botInput(rng: { r: number }, held: number, t: number, slot: number): number {
  rng.r = nextRng(rng.r);
  if ((rng.r >>> 0) % 9 === 0) held ^= [IN_LEFT, IN_RIGHT, IN_SPECIAL, IN_LEFT | IN_RIGHT][(rng.r >>> 6) & 3]!;
  return held | (t % 240 === slot * 5 ? IN_LAUNCH : 0);
}

function setupRoom(latencies: number[], jitter = 0) {
  const net = new VirtualNetwork(jitter);
  const ids = latencies.map((_, i) => `p${i}`);
  const transports = ids.map((id, i) => net.join(id, latencies[i]!));
  const clients = transports.map((tr, slot) => new RollbackClient({
    table, seed: 777, playerCount: ids.length, slot, transport: tr, host: ids[0]!,
    inputDelay: 2, maxRollback: 12, hashEvery: 30, record: slot === 0,
  }));
  let host = new HostArbiter({ transport: transports[0]!, slots: ids, deadlineTicks: 8 });
  const hostRef = { host, hostSlot: 0 };
  transports.forEach((tr, slot) => tr.onMessage((from, msg) => {
    if (slot === hostRef.hostSlot) hostRef.host.handle(from, msg);
    clients[slot]!.handle(from, msg);
  }));
  return { net, ids, transports, clients, hostRef };
}

describe("host-arbitrated rollback", () => {
  it("4 players with different latency end up bit-identical", () => {
    const { net, clients, hostRef } = setupRoom([5, 30, 60, 90], 10);
    const rngs = clients.map((_, i) => ({ r: 1000 + i }));
    const held = clients.map(() => 0);
    const TICKS = 60 * 30;
    for (let frame = 0; frame < TICKS + 60; frame++) {
      clients.forEach((c, i) => {
        if (frame < TICKS) held[i] = botInput(rngs[i]!, held[i]!, c.localTick, i);
        c.advance(frame < TICKS ? held[i]! : 0);
      });
      hostRef.host.update(clients[0]!.localTick);
      net.advance(TICK_MS);
    }
    const target = Math.min(...clients.map((c) => c.confirmedTick));
    expect(target).toBeGreaterThan(TICKS - 30);
    // compare confirmed states at the same tick by replaying the shared confirm log
    const ref = new Simulation(table, 777, 4);
    for (let t = 0; t <= target; t++) ref.step(clients[0]!.confirmLog[t]!);
    for (const c of clients) {
      const s = new Simulation(table, 777, 4);
      for (let t = 0; t <= target; t++) s.step(c.confirmLog[t]!);
      expect(s.hash()).toBe(ref.hash());
    }
    expect(hostRef.host.desyncs).toEqual([]);
    // the host's recording is a valid replay
    const replay = clients[0]!.replay()!;
    expect(verifyReplay(replay, { [testTable.id]: testTable }).ok).toBe(true);
  });

  it("late inputs are replaced by the previous input (no lag-switch advantage)", () => {
    const { net, clients, hostRef } = setupRoom([5, 400]); // player 1 is ~400ms away: beyond the deadline
    for (let frame = 0; frame < 300; frame++) {
      clients.forEach((c) => c.advance(frame % 20 < 10 ? IN_LEFT : 0));
      hostRef.host.update(clients[0]!.localTick);
      net.advance(TICK_MS);
    }
    expect(hostRef.host.lateInputs).toBeGreaterThan(0);
    expect(clients[0]!.confirmedTick).toBeGreaterThan(200);
  });

  it("host migration: a remaining player takes over and the match continues identically", () => {
    const { net, ids, transports, clients, hostRef } = setupRoom([5, 20, 40]);
    const rngs = clients.map((_, i) => ({ r: 50 + i }));
    const held = clients.map(() => 0);
    let alive = [0, 1, 2];
    for (let frame = 0; frame < 900; frame++) {
      if (frame === 400) {
        // host (slot 0) vanishes; slot 1 (next in join order) becomes host
        net.disconnect(ids[0]!);
        alive = [1, 2];
        const heir = clients[1]!;
        // the heir may know confirmations the others do not: everyone resumes from the heir's confirmed tick
        hostRef.host = new HostArbiter({
          transport: transports[1]!, slots: ids, deadlineTicks: 8,
          startTick: heir.confirmedTick + 1, lastInputs: heir.lastConfirmedInputs, absent: [0],
        });
        hostRef.hostSlot = 1;
        // re-send confirmations the other survivors may have missed
        for (const i of alive) {
          const c = clients[i]!;
          for (let t = c.confirmedTick + 1; t <= heir.confirmedTick; t++) {
            transports[1]!.send(ids[i]!, { t: "confirm", tick: t, inputs: heir.confirmLog[t]! });
          }
          c.setHost(ids[1]!);
        }
      }
      for (const i of alive) {
        held[i] = botInput(rngs[i]!, held[i]!, clients[i]!.localTick, i);
        clients[i]!.advance(held[i]!);
      }
      hostRef.host.update(clients[hostRef.hostSlot]!.localTick);
      net.advance(TICK_MS);
    }
    const [a, b] = [clients[1]!, clients[2]!];
    const upTo = Math.min(a.confirmedTick, b.confirmedTick);
    expect(upTo).toBeGreaterThan(800);
    expect(a.confirmLog.slice(0, upTo + 1)).toEqual(b.confirmLog.slice(0, upTo + 1));
    expect(hostRef.host.desyncs).toEqual([]);
  });
});

describe("separate-table verification", () => {
  it("accepts an honest player and flags a tampered hash", () => {
    const sim = new Simulation(table, 9, 1);
    const verifier = new TableVerifier(table, 9);
    const w = new InputTrackWriter();
    const rng = { r: 3 };
    let held = 0, sentFrom = 0, sentUpTo = 0;
    for (let t = 0; t < 600; t++) {
      held = botInput(rng, held, t, 0);
      sim.step([held]);
      w.push(t, held);
      if ((t + 1) % 60 === 0) {
        // stream the new chunk + claimed hash (the last one is a lie)
        const chunk: number[] = [];
        for (let k = sentUpTo; k < w.data.length; k += 2) chunk.push(w.data[k]!, w.data[k + 1]!);
        sentUpTo = w.data.length;
        verifier.addInputs(sentFrom, t, chunk);
        sentFrom = t + 1;
        verifier.claimHash(t, t === 599 ? "deadbeef" : sim.hash());
        verifier.catchUp();
      }
    }
    expect(verifier.mismatches.map((m) => m.tick)).toEqual([599]);
  });
});
