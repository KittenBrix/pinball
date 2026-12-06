import { describe, it, expect } from "vitest";
import { Rooms, type SignalOut } from "./rooms.ts";

function client(id: string) {
  const inbox: SignalOut[] = [];
  return { id, inbox, send: (m: SignalOut) => inbox.push(m) };
}

describe("signaling rooms", () => {
  it("hosts, joins and relays signals within a room only", () => {
    const rooms = new Rooms(() => 0.5);
    const h = client("h"), a = client("a"), x = client("x");
    rooms.handle(h, { type: "host" });
    const code = (h.inbox[0] as { code: string }).code;
    rooms.handle(a, { type: "join", code: code.toLowerCase() });
    expect(a.inbox[0]).toMatchObject({ type: "joined", host: "h" });
    expect(h.inbox[1]).toEqual({ type: "peer-joined", peer: "a" });
    rooms.handle(a, { type: "signal", to: "h", data: { sdp: 1 } });
    expect(h.inbox[2]).toEqual({ type: "signal", from: "a", data: { sdp: 1 } });
    rooms.handle(x, { type: "signal", to: "h", data: 1 });
    expect(x.inbox[0]).toMatchObject({ type: "error" });
  });

  it("caps rooms at 4 and announces leavers", () => {
    const rooms = new Rooms(() => 0.1);
    const h = client("h");
    rooms.handle(h, { type: "host" });
    const code = (h.inbox[0] as { code: string }).code;
    const others = ["a", "b", "c", "d"].map(client);
    others.forEach((c) => rooms.handle(c, { type: "join", code }));
    expect(others[3]!.inbox[0]).toMatchObject({ type: "error", message: "room full" });
    rooms.leave(h);
    expect(others[0]!.inbox.at(-1)).toEqual({ type: "peer-left", peer: "h" });
  });
});
