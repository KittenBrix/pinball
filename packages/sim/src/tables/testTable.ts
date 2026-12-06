import type { TableDef, Pt } from "../table.ts";
import { IN_LEFT, IN_RIGHT, IN_SPECIAL } from "../input.ts";

/**
 * Hand-written table used by the engine's own tests. It exercises every
 * feature without depending on @pinball/tablekit. Real tables are authored
 * with tablekit (code + SVG) and baked to JSON, see /tables.
 */
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const octagon = (cx: number, cy: number, r: number): Pt[] =>
  [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]].map(([x, y]) => [cx + x! * r, cy + y! * r] as Pt);

export const testTable: TableDef = {
  id: "test-01",
  width: 600,
  height: 1000,
  ballRadius: 13.5,
  gravity: 1100,
  maxSpeed: 5000,
  restitution: 0.55,
  maxBalls: 3,
  drainY: 1000,
  launcher: { x: 580, y: 900, speed: 3600, speedJitter: 150 },
  walls: [
    { id: "outer", points: [[0, 1000], [0, 90], [90, 0], [490, 0], [600, 110], [600, 1000]] },
    { id: "lane", points: [[560, 260], [560, 1000]] },
    { id: "left-slope", points: [[0, 720], [168, 862]] },
    { id: "right-slope", points: [[560, 720], [392, 862]] },
    { id: "left-sling", points: [[90, 640], [150, 760]], restitution: 0.9 },
    { id: "right-sling", points: [[470, 640], [410, 760]], restitution: 0.9 },
  ],
  zones: [
    { id: "well", points: octagon(280, 170, 110), magnet: { x: 280, y: 170, strength: 2500, radius: 110 }, active: { mode: "duty", on: 180, off: 120 } },
    { id: "wind", points: box(20, 420, 110, 640), force: [0, -2600], active: { mode: "duty", on: 120, off: 120 } },
    { id: "rollover", points: box(240, 60, 320, 100), onEnter: { score: 50, xp: 5 } },
    { id: "mud", points: box(440, 500, 540, 620), dampingPerStep: 0.995 },
  ],
  posts: [
    { x: 280, y: 560, r: 10 },
    { x: 140, y: 470, r: 8 },
    { x: 420, y: 470, r: 8 },
  ],
  bumpers: [
    { x: 200, y: 300, r: 26, kick: 900, score: 100, xp: 10 },
    { x: 360, y: 300, r: 26, kick: 900, score: 100, xp: 10 },
    { x: 280, y: 410, r: 26, kick: 900, score: 150, xp: 15 },
  ],
  flippers: [
    { x: 170, y: 870, length: 78, radius: 9, restDeg: 30, activeDeg: -25, degPerSec: 1800, button: IN_LEFT, player: 0 },
    { x: 390, y: 870, length: 78, radius: 9, restDeg: 150, activeDeg: 205, degPerSec: 1800, button: IN_RIGHT, player: 0 },
  ],
  punchers: [
    { x: 280, y: 820, radius: 70, impulseX: 0, impulseY: -3200, cooldownTicks: 90, button: IN_SPECIAL, player: 0 },
  ],
};
