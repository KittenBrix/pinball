# Designing tables

Tables are authored in **TypeScript + SVG**, baked to JSON, and loaded by the game.

```
packages/tables/src/<name>/table.svg   geometry (draw it in Inkscape, Illustrator, Figma, or by hand)
packages/tables/src/<name>/table.ts    behaviour (code), default export build(svg) => TableDef
packages/tables/baked/                 generated: <id>.json + index.ts   (npm run bake)
```

`npm run dev` and `npm run build` bake automatically; the test suite fails if baked output is stale.
Open a specific table with `http://localhost:5173/?table=<id>`.

## SVG conventions

* 1 SVG unit = 1 mm. Set `viewBox="0 0 <width> <height>"` to the table size. y grows towards the drain.
* Supported: `path` (all commands incl. curves/arcs), `rect`, `circle`, `ellipse`, `line`, `polygon`, `polyline`,
  nested `<g>` with transforms. Curves are flattened to 0.5 mm.
* Not supported: `<use>` clones (unlink them), rounded `rect` corners (use a path), strokes as geometry
  (the centre line is what collides; the ball radius is added by the engine).
* Elements without `id` or `data-role` are ignored, so artwork can live in the same file.

## Three ways to give shapes behaviour

**1. `data-role` attributes in the SVG (no code)**

| role | element | attributes |
|---|---|---|
| `wall` | any | `data-restitution`, `data-layers="0 1"` |
| `zone` | closed shape | `data-slope="angleDeg,strength"`, `data-force="x,y"`, `data-magnet="strength[,radius]"`, `data-friction="0..1"`, `data-when`, `data-score`, `data-xp`, `data-set-layer`, `data-drain="true"`, `data-layers`, `data-enter-dir="deg"` |
| `drain` | closed shape | |
| `bumper` | circle | `data-kick`, `data-score`, `data-xp` |
| `post` | circle | |
| `flipper` | line: pivot (x1,y1) to tip (x2,y2) | `data-swing` (deg), `data-speed`, `data-button`, `data-player` |
| `puncher` | circle | `data-impulse="x,y"`, `data-cooldown` (s), `data-button` |
| `launcher` | any (its centre) | `data-speed`, `data-jitter` |

`data-when`: `always` | `cycle:on,off[,phase]` (seconds) | `button:left|right|launch|special[,player]`.

**2. SVG shapes by id, behaviour in code**

```ts
t.walls("left-sling", { restitution: 0.9 });
t.walls(svg.get("left-sling").mirrorX(280));                // symmetric partner
t.slope("left-inlane", 60, 800);                             // angle (0 = right, 90 = down), mm/s^2
t.magnet("captive", 4000, { when: { button: "special" } });
t.zone("bog", { friction: 0.8, onEnter: { xp: 5 } });
```

**3. Shapes in code**

```ts
t.zone(Shape.ellipse(450, 700, 45, 28), { friction: 0.7 });
t.zone(Shape.path("M100 100 Q200 50 300 100 L300 140 L100 140 Z"), { slope: { angleDeg: -90, strength: 900 } });
t.bumper(Shape.circle(300, 300, 25), { score: 500 });
Shape.regular(6, 300, 300, 40).rotate(15).translate(10, 0);   // transforms return new shapes
```

## Zone behaviours (combine freely in one zone)

| behaviour | option | units | use for |
|---|---|---|---|
| constant force | `force: [x, y]` or `slope: { angleDeg, strength }` | mm/s^2 | slopes, wind tunnels, conveyors, kickback lanes |
| magnet | `magnet: { strength, radius?, center? }` | mm/s^2, mm | captive magnets, gravity wells (+ attracts, - repels); linear falloff |
| friction | `friction: 0..1` | fraction of speed lost per second | sand, mud, brakes, "slow" debuffs |
| enter trigger | `onEnter: { score, xp }` | | rollovers, lanes, RPG events |
| layer switch | `setLayer: n` (+ `enterDirDeg`) | | ramps, habitrails, upper playfields |
| drain | `drain: true` | | outlanes, pits |
| activation | `when: "always" \| { on, off, phase } \| { button, player }` | seconds | timed hazards, player abilities |
| filter | `layers: [0]` | | effects only on some layers |

Zones with triggers (`onEnter`, `setLayer`, `drain`) are limited to 32 per table (the builder sorts them first).
Continuous zones are unlimited.

## Layers (ramps)

Every ball has a layer (0 = playfield). Walls have a layer mask (`layers`, default `[0]`); posts, bumpers and
flippers are layer 0. A ball only collides with walls of its own layer, so a ramp is rails on layer 1 plus
zones that move balls between layers:

```ts
t.ramp({
  entry: "ramp-entry", exit: "ramp-exit", rails: ["rail-a", "rail-b"], layer: 1,
  uphill: { area: "ramp-surface", angleDeg: 90, strength: 700 },  // pulls back: weak shots roll back down
});
t.zone("ramp-fallback", { setLayer: 0, layers: [1] });           // where a failed shot rolls back out
```

The entry only lifts balls moving up the ramp (`enterDirDeg`), so balls falling past it stay on the playfield.
Make the cabinet's outer walls solid on every layer (`data-layers="0 1"`) so raised balls cannot leave the table.

## Why bake?

Authoring code uses floats freely (curve flattening, `Math.cos`, `Math.pow`). Baking runs it once and writes
plain numbers, so every peer loads identical data and gets the same table hash; replays record that hash.
Changing a table changes its hash: old replays of it stop verifying (as intended).
