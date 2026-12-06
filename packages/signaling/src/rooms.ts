/**
 * Room-code matchmaking for WebRTC. Holds no game state and runs no game
 * logic: it only relays connection-setup messages (offer/answer/ICE) between
 * the host and joiners until they are connected peer-to-peer.
 */
export type SignalIn =
  | { type: "host" } // create a room, become its host
  | { type: "join"; code: string }
  | { type: "signal"; to: string; data: unknown }; // relay SDP / ICE to a peer in the same room

export type SignalOut =
  | { type: "hosted"; code: string; you: string }
  | { type: "joined"; code: string; you: string; host: string }
  | { type: "peer-joined"; peer: string }
  | { type: "peer-left"; peer: string }
  | { type: "signal"; from: string; data: unknown }
  | { type: "error"; message: string };

export interface Client {
  id: string;
  send(msg: SignalOut): void;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
export const MAX_ROOM_SIZE = 4;

export class Rooms {
  private rooms = new Map<string, { host: string; members: Map<string, Client> }>();
  private roomOf = new Map<string, string>();

  constructor(private readonly random: () => number = Math.random) {}

  private newCode(): string {
    for (;;) {
      let c = "";
      for (let i = 0; i < 4; i++) c += CODE_ALPHABET[Math.floor(this.random() * CODE_ALPHABET.length)];
      if (!this.rooms.has(c)) return c;
    }
  }

  handle(client: Client, msg: SignalIn): void {
    switch (msg.type) {
      case "host": {
        this.leave(client);
        const code = this.newCode();
        this.rooms.set(code, { host: client.id, members: new Map([[client.id, client]]) });
        this.roomOf.set(client.id, code);
        client.send({ type: "hosted", code, you: client.id });
        return;
      }
      case "join": {
        const code = String(msg.code ?? "").toUpperCase();
        const room = this.rooms.get(code);
        if (!room) return client.send({ type: "error", message: "no such room" });
        if (room.members.size >= MAX_ROOM_SIZE) return client.send({ type: "error", message: "room full" });
        this.leave(client);
        room.members.set(client.id, client);
        this.roomOf.set(client.id, code);
        client.send({ type: "joined", code, you: client.id, host: room.host });
        room.members.get(room.host)?.send({ type: "peer-joined", peer: client.id });
        return;
      }
      case "signal": {
        const code = this.roomOf.get(client.id);
        const target = code ? this.rooms.get(code)?.members.get(msg.to) : undefined;
        if (!target) return client.send({ type: "error", message: "peer not in your room" });
        target.send({ type: "signal", from: client.id, data: msg.data });
        return;
      }
      default:
        client.send({ type: "error", message: "unknown message" });
    }
  }

  leave(client: Client): void {
    const code = this.roomOf.get(client.id);
    if (!code) return;
    this.roomOf.delete(client.id);
    const room = this.rooms.get(code);
    if (!room) return;
    room.members.delete(client.id);
    for (const m of room.members.values()) m.send({ type: "peer-left", peer: client.id });
    if (room.members.size === 0) this.rooms.delete(code);
    // if the host left, peers keep their own P2P links and run host migration themselves
  }
}
