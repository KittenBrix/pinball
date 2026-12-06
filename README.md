# Pinball

A pinball / RPG hybrid built on a custom **deterministic fixed-point** simulation, with
host-run rollback multiplayer (up to 4 players) and verifiable replays.

## Quick start

```bash
npm install
npm test               # all unit tests (sim, replay, net, signaling)
npm run dev            # play the demo table at http://localhost:5173 (also reachable from your LAN/phone)
npm run record-sample  # bot-plays 2 minutes, writes replays/sample-1234.json
npm run verify -- replays/sample-1234.json
npm run det-test       # same match in Node + every installed Playwright browser, hashes must match
npm run signaling      # room-code signaling server on ws://localhost:8787
npm run bake           # bake tables (TypeScript + SVG) into packages/tables/baked
```

**Designing tables:** see [docs-tables.md](docs-tables.md). Draw shapes in SVG, give them behaviour with
`data-role` attributes or code (slopes, magnets, friction, wind, rollovers, ramps/layers, drains), bake, play.

`det-test` needs Playwright for the browser part: `npm i -D playwright && npx playwright install chromium firefox webkit`.
It also writes `.det-test/det.html`, a single file you can open on a phone, Raspberry Pi or TV browser
and compare the printed final hash against `npm run det-test` on your PC.

Controls: `Z`/`←` left flipper, `/`/`→` right flipper, `Space` launch, `X` special (puncher).
Touch: left third / right third = flippers, centre bottom = launch, centre top = special.
Gamepad: LB/RB (or triggers, d-pad) flippers, A launch, B/X special.

## Layout

```
packages/
  sim/        deterministic simulation: Q16.16 maths, physics, zones, layers, devices, RPG counters, RNG
  tablekit/   table authoring: SVG reader, path flattening, Shape, TableBuilder, data-role import
  tables/     table sources (src/<name>/table.ts + table.svg) and baked JSON (baked/)
  replay/     replay format, run-length input recording, verifier
  net/        host arbiter, rollback client, separate-table verifier, virtual network for tests
  client/     Vite + PixiJS v8 browser client (fixed timestep, interpolated rendering)
  signaling/  tiny WebSocket room-code server for WebRTC setup (no game logic)
tools/
  verify-cli/ npm run verify / record-sample
  det-test/   cross-engine determinism test
  gen-trig/   regenerates the committed sine table
  bake-tables/ bakes packages/tables/src into packages/tables/baked
```

## The simulation (`packages/sim`)

* **All state is one `Int32Array`** (`state.ts`). Save = copy, restore = copy back, hash = FNV-1a of the array.
  Anything that affects the future (RNG, cooldowns, XP, levels) lives in it; anything cosmetic does not.
* **Q16.16 fixed point** (`fixed.ts`). Trig comes from a committed lookup table (`trigTable.ts`, generated once by
  `tools/gen-trig`), so `Math.sin` & co. never run in game logic.
* **Ticks**: 60 input ticks/s, 4 physics substeps per tick (240 Hz). Each substep is further split into
  micro-steps so no ball or flipper tip moves more than half a ball radius at a time. That is the tunnelling
  protection for fast balls, fast flippers and ball-ball hits.
* **Table parts** (`table.ts`): polyline/polygon walls (per-wall restitution and layer mask), polygon **zones**
  (force/slope, magnet, friction, enter triggers for score/XP, layer switch for ramps, drain; always / timed /
  button-held; optional one-way direction), posts, bumpers (kick + score + XP + seeded crits), flippers (rotating
  capsules with surface velocity), punchers (authored impulse, cooldown). `tables/testTable.ts` is a hand-written
  table for engine tests; real tables live in `packages/tables`.
* **Layers**: each ball has a layer; walls collide only with balls on their layers. Ramps = rails on layer 1 +
  zones that switch layers.
* **Inputs** are a 4-bit mask per player per tick (`input.ts`). That is all that is networked or recorded.
* **RPG hook**: per-player score, XP, level in state; `xpForLevel()` in `step.ts`; balls remember who touched
  them last for credit. Loadouts are recorded in replays but not yet fed into the sim.

### Determinism rules (read before touching `sim`)

1. No `Math.random`, `Date`, `performance.now`, or `Math.sin/cos/tan/atan2/pow/exp/log` in `sim`.
2. Store only int32. Wide intermediates may use doubles: `+ - * /` and `Math.sqrt` are correctly rounded IEEE
   in every JS engine, so they are still bit-identical. Truncate back with `| 0` / `Math.trunc`.
3. Iterate arrays in index order; never depend on `Map`/`Set`/object key order.
4. Any behaviour change → bump `SIM_BUILD_ID` in `simulation.ts` (old replays then report `sim-build`).
5. Run `npm test && npm run det-test` before committing sim changes.

A native port (C/Rust/GDScript) must use int64/int128 maths or identical double ops with FMA contraction off.

## Multiplayer (`packages/net`)

**Room host = referee.** No regional servers; one peer hosts.

* **Shared raid tables**: every peer runs a `RollbackClient`. Inputs are sent `inputDelay` ticks ahead to the host's
  `HostArbiter`, which confirms the official inputs for each tick and relays them. Late inputs (past
  `deadlineTicks`) are replaced with the player's previous input, so lag-switching gains nothing. The host's own
  player goes through the same path and delay. Clients send confirmed-state hashes; the host records desyncs.
* **Host migration**: every peer keeps the confirmed input log, so the next player in join order can create a new
  `HostArbiter` from its own confirmed tick (`startTick`, `lastInputs`, `absent`) and the others `setHost()`.
  Covered by a test.
* **Separate tables**: players stream run-length inputs; the host re-runs each table with `TableVerifier` and
  checks claimed hashes. Cross-player events (`{t:"event", applyTick}`) should only be forwarded once the host's
  copy has produced them, and are applied at a future tick on the target table. (Message type is defined; wiring
  events into the sim as an extra input channel is the next step.)
* **Transport**: `Transport` interface. `VirtualNetwork` (latency, jitter, disconnects) is used in tests.
  Still to do: a WebRTC `Transport` (data channel, `ordered:false, maxRetransmits:0`) using `packages/signaling`
  for setup, plus STUN and a TURN server (coturn or a hosted TURN) for strict NATs/mobile networks.

## Replays (`packages/replay`)

A replay holds sim build id, table id + hash, seed, player count, loadouts, run-length inputs per player,
a state-hash checkpoint every second, and the final hash/scores. `verifyReplay()` re-simulates it and reports the
first checkpoint where it diverges. A 2-minute, 2-player replay is ~16 KB of JSON. Because all randomness comes
from the seed, a verifier (or a curious player) can also predict crits; that is intentional.

## Suggested next steps

1. WebRTC transport + lobby UI on top of `signaling`; run a 2-tab local match.
2. Cross-player events as a sim input channel (separate-table mode).
3. Feed loadouts / device stats into the sim (RPG layer), and an inter-table progression screen.
4. More device types (spinners, drop targets, kickers, diverters/gates driven by game state), and a live
   table preview that re-bakes on save.
5. Binary wire format; only rebuild prediction on misprediction; time sync between peers.
6. Content-hash `SIM_BUILD_ID` at build time and archive every released sim bundle for old-replay verification.
