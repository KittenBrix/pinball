import { describe, it, expect } from "vitest";
import { compileTable, Simulation, IN_LEFT, IN_RIGHT, IN_SPECIAL } from "@pinball/sim";
import { parsePath } from "./path.ts";
import { parseSvg } from "./svg.ts";
import { Shape } from "./shape.ts";
import { TableBuilder } from "./builder.ts";
import { applySvgRoles, parseWhen } from "./roles.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

describe("path parser", () => {
  it("handles absolute/relative lines, H/V and close", () => {
    const [p] = parsePath("M10 10 h20 v20 H10 z");
    expect(p!.closed).toBe(true);
    expect(p!.points).toEqual([[10, 10], [30, 10], [30, 30], [10, 30]]);
    const [q] = parsePath("m0,0 10,0 0,10"); // implicit lineto after moveto
    expect(q!.points).toEqual([[0, 0], [10, 0], [10, 10]]);
  });

  it("flattens curves within tolerance", () => {
    // quarter circle approximated by a cubic: every point ~100 from origin
    const k = 55.228475;
    const [p] = parsePath(`M100 0 C100 ${k} ${k} 100 0 100`, 0.1);
    for (const [x, y] of p!.points) expect(Math.abs(Math.hypot(x, y) - 100)).toBeLessThan(0.1);
    expect(p!.points.length).toBeGreaterThan(5);
  });

  it("flattens arcs (including compact flags) to the right radius and end point", () => {
    const [p] = parsePath("M0 50 a50 50 0 1150 50", 0.05); // flags "11" written without separator
    const last = p!.points.at(-1)!;
    expect(near(last[0], 50) && near(last[1], 100)).toBe(true);
    // circle centre for this arc (large, sweep) is (50,50): all points at r=50
    for (const [x, y] of p!.points) expect(Math.abs(Math.hypot(x - 50, y - 50) - 50)).toBeLessThan(0.06);
  });

  it("splits subpaths", () => {
    expect(parsePath("M0 0 L10 0 M20 0 L30 0 L30 10 Z")).toHaveLength(2);
  });
});

describe("svg reader", () => {
  const svg = `<?xml version="1.0"?>
  <!-- comment <rect id="ghost"/> -->
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 1000">
    <defs><circle id="in-defs" cx="1" cy="1" r="1"/></defs>
    <g transform="translate(100 200)">
      <rect id="box" x="0" y="0" width="50" height="20"/>
      <g transform="scale(2)"><circle id="c" cx="10" cy="10" r="5"/></g>
    </g>
    <line id="l" x1="1" y1="2" x2="3" y2="4"/>
    <polygon id="tri" points="0,0 10,0 5,8"/>
    <path id="p" d="M0 0 L10 10" transform="rotate(90)"/>
  </svg>`;
  const doc = parseSvg(svg);

  it("reads size, ids, and skips defs/comments", () => {
    expect([doc.width, doc.height]).toEqual([600, 1000]);
    expect([...doc.byId.keys()].sort()).toEqual(["box", "c", "l", "p", "tri"]);
  });
  it("applies nested transforms", () => {
    expect(doc.get("box").bbox()).toEqual({ x0: 100, y0: 200, x1: 150, y1: 220 });
    const c = doc.get("c").meta.circle!;
    expect([c.cx, c.cy, c.r]).toEqual([120, 220, 10]);
    const [, end] = doc.get("p").points;
    expect(near(end![0], -10) && near(end![1], 10)).toBe(true);
  });
  it("gives helpful errors", () => {
    expect(() => doc.get("nope")).toThrow(/no shape with id "nope"/);
    expect(() => parseSvg(`<svg><use href="#x"/></svg>`)).toThrow(/<use> is not supported/);
  });
});

describe("TableBuilder", () => {
  it("builds a table from code shapes and compiles it", () => {
    const t = new TableBuilder({ id: "code", width: 400, height: 800 })
      .walls(Shape.polygon([[0, 800], [0, 0], [400, 0], [400, 800]]).subpaths[0]!.points, { closed: false })
      .slope(Shape.rect(0, 0, 400, 300), 90, 500)
      .magnet(Shape.circle(200, 400, 60), 3000, { when: { button: "special" } })
      .zone(Shape.rect(150, 50, 100, 30), { onEnter: { score: 25 } })
      .zone(Shape.rect(0, 600, 100, 100), { friction: 0.5 })
      .bumper(Shape.circle(200, 200, 25))
      .flipper([[120, 700], [190, 730]])
      .flipper([[280, 700], [210, 730]])
      .launcher(380, 700);
    const def = t.build();
    expect(def.zones[0]!.onEnter).toEqual({ score: 25 }); // trigger zones are moved first
    expect(def.zones.find((z) => z.magnet)!.active).toEqual({ mode: "button", button: IN_SPECIAL, player: 0 });
    expect(def.flippers[0]!.button).toBe(IN_LEFT);
    expect(def.flippers[1]!.button).toBe(IN_RIGHT);
    expect(def.flippers[0]!.activeDeg).toBeLessThan(def.flippers[0]!.restDeg);
    const friction = def.zones.find((z) => z.dampingPerStep)!.dampingPerStep!;
    expect(Math.pow(friction, 240)).toBeCloseTo(0.5, 3);
    const slope = def.zones.find((z) => z.force)!.force!;
    expect(slope[1]).toBeCloseTo(500, 6);
    const sim = new Simulation(compileTable(def), 1, 1);
    for (let i = 0; i < 120; i++) sim.step([0]);
    expect(sim.tick).toBe(120);
  });

  it("applies SVG data-roles", () => {
    const doc = parseSvg(`<svg viewBox="0 0 600 1000">
      <path id="outer" data-role="wall" d="M0 1000 V0 H600 V1000"/>
      <rect id="wind" data-role="zone" data-slope="-90,2000" data-when="cycle:2,2" x="20" y="400" width="80" height="200"/>
      <circle id="mag" data-role="zone" data-magnet="2500,90" data-when="button:special" cx="300" cy="200" r="100"/>
      <rect id="roll" data-role="zone" data-score="50" data-xp="5" x="250" y="40" width="100" height="30"/>
      <circle id="b1" data-role="bumper" data-score="200" cx="200" cy="300" r="26"/>
      <line id="fl" data-role="flipper" x1="170" y1="870" x2="240" y2="910"/>
      <line id="fr" data-role="flipper" x1="390" y1="870" x2="320" y2="910"/>
      <circle id="punch" data-role="puncher" data-impulse="0,-3000" cx="280" cy="820" r="60"/>
      <circle id="launch" data-role="launcher" cx="580" cy="900" r="5"/>
      <rect id="art" x="0" y="0" width="10" height="10"/>
    </svg>`);
    const t = new TableBuilder({ id: "svg", width: 600, height: 1000 }).useSvg(doc);
    const handled = applySvgRoles(t, doc);
    expect(handled).toHaveLength(9);
    const def = t.build();
    expect(def.walls).toHaveLength(1);
    expect(def.zones.map((z) => z.id)).toEqual(["roll", "wind", "mag"]);
    expect(def.zones[1]!.active).toEqual({ mode: "duty", on: 120, off: 120, phase: 0 });
    expect(def.zones[2]!.magnet).toEqual({ x: 300, y: 200, strength: 2500, radius: 90 });
    expect(def.bumpers[0]!.score).toBe(200);
    expect(def.flippers).toHaveLength(2);
    expect(def.launcher.x).toBe(580);
    expect(() => compileTable(def)).not.toThrow();
  });

  it("rejects mismatched svg size and bad roles", () => {
    expect(() => new TableBuilder({ id: "x", width: 600, height: 1000 }).useSvg(parseSvg(`<svg viewBox="0 0 100 100"></svg>`))).toThrow(/viewBox/);
    const doc = parseSvg(`<svg viewBox="0 0 10 10"><rect id="r" data-role="spinner" width="1" height="1"/></svg>`);
    expect(() => applySvgRoles(new TableBuilder({ id: "x", width: 10, height: 10 }).useSvg(doc), doc)).toThrow(/r: unknown data-role/);
    expect(() => parseWhen("sometimes")).toThrow();
  });
});
