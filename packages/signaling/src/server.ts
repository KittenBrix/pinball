/**
 * Tiny WebSocket signaling server. Usage: npm run signaling   (PORT env, default 8787)
 * Deploy anywhere that runs Node (or port Rooms to a Cloudflare Worker / Durable Object).
 * You will also want a TURN server (e.g. coturn) for players behind strict NATs.
 */
import { WebSocketServer } from "ws";
import { randomUUID } from "node:crypto";
import { Rooms, type SignalIn } from "./rooms.ts";

const port = Number(process.env.PORT ?? 8787);
const rooms = new Rooms();
const wss = new WebSocketServer({ port, maxPayload: 64 * 1024 });

wss.on("connection", (ws) => {
  const client = { id: randomUUID().slice(0, 8), send: (m: unknown) => ws.send(JSON.stringify(m)) };
  ws.on("message", (raw) => {
    let msg: SignalIn;
    try { msg = JSON.parse(String(raw)); } catch { return client.send({ type: "error", message: "bad json" }); }
    rooms.handle(client, msg);
  });
  ws.on("close", () => rooms.leave(client));
});

console.log(`signaling server on ws://localhost:${port}`);
