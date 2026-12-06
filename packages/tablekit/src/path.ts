/**
 * SVG path data parser + flattener: M L H V C S Q T A Z, absolute and relative.
 * Curves and arcs are flattened into points with a maximum deviation of `tol` mm.
 */
import { type Pt, arcSegments, cleanPoints } from "./geom.ts";

export interface Subpath {
  points: Pt[];
  closed: boolean;
}

class Scanner {
  i = 0;
  constructor(private readonly s: string) {}
  private skip(): void {
    while (this.i < this.s.length && /[\s,]/.test(this.s[this.i]!)) this.i++;
  }
  done(): boolean {
    this.skip();
    return this.i >= this.s.length;
  }
  peekCommand(): string | undefined {
    this.skip();
    const c = this.s[this.i];
    return c && /[MmLlHhVvCcSsQqTtAaZz]/.test(c) ? c : undefined;
  }
  command(): string {
    const c = this.peekCommand();
    if (!c) throw new Error(`path: expected command at ${this.i} in "${this.s.slice(this.i, this.i + 20)}"`);
    this.i++;
    return c;
  }
  hasNumber(): boolean {
    this.skip();
    return this.i < this.s.length && /[-+.\d]/.test(this.s[this.i]!);
  }
  number(): number {
    this.skip();
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(this.s.slice(this.i));
    if (!m) throw new Error(`path: expected number at ${this.i} in "${this.s.slice(this.i, this.i + 20)}"`);
    this.i += m[0].length;
    return Number(m[0]);
  }
  /** arc flags may be written without separators: "0 01" or "011" */
  flag(): number {
    this.skip();
    const c = this.s[this.i];
    if (c !== "0" && c !== "1") throw new Error(`path: expected arc flag at ${this.i}`);
    this.i++;
    return c === "1" ? 1 : 0;
  }
}

function cubic(out: Pt[], p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol: number): void {
  const dd = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]),
  );
  const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt((0.75 * dd) / tol))));
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
}

function quad(out: Pt[], p0: Pt, p1: Pt, p2: Pt, tol: number): void {
  const dd = Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]);
  const n = Math.min(256, Math.max(1, Math.ceil(Math.sqrt((0.25 * dd) / tol))));
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    out.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
  }
}

/** SVG elliptical arc (endpoint parameterisation, spec F.6.5). */
function arc(out: Pt[], p0: Pt, rx: number, ry: number, phiDeg: number, large: number, sweep: number, p1: Pt, tol: number): void {
  if (rx === 0 || ry === 0) { out.push(p1); return; }
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let co = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cxp = (co * rx * y1) / ry, cyp = (-co * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (p0[0] + p1[0]) / 2;
  const cy = sin * cxp + cos * cyp + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
  let dt = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = arcSegments(Math.max(rx, ry), dt, tol);
  for (let k = 1; k <= n; k++) {
    const t = t1 + (dt * k) / n;
    const ex = rx * Math.cos(t), ey = ry * Math.sin(t);
    out.push(k === n ? p1 : [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy]);
  }
}

export function parsePath(d: string, tol = 0.5): Subpath[] {
  const sc = new Scanner(d);
  const subs: Subpath[] = [];
  let cur: Pt[] = [];
  let pos: Pt = [0, 0], start: Pt = [0, 0];
  let lastCtrl: Pt | undefined, lastCmd = "";
  const finish = (closed: boolean) => {
    const pts = cleanPoints(cur, closed);
    if (pts.length >= 2) subs.push({ points: pts, closed });
    cur = [];
  };
  let cmd = "";
  while (!sc.done()) {
    const next = sc.peekCommand();
    if (next) cmd = sc.command();
    else if (!cmd) throw new Error("path must start with a command");
    else if (cmd === "M") cmd = "L"; // implicit lineto after moveto
    else if (cmd === "m") cmd = "l";
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const pt = (): Pt => { const x = sc.number(), y = sc.number(); return rel ? [pos[0] + x, pos[1] + y] : [x, y]; };
    switch (C) {
      case "M":
        if (cur.length) finish(false);
        pos = pt(); start = pos; cur.push(pos); lastCtrl = undefined;
        break;
      case "L": pos = pt(); cur.push(pos); lastCtrl = undefined; break;
      case "H": { const x = sc.number(); pos = [rel ? pos[0] + x : x, pos[1]]; cur.push(pos); lastCtrl = undefined; break; }
      case "V": { const y = sc.number(); pos = [pos[0], rel ? pos[1] + y : y]; cur.push(pos); lastCtrl = undefined; break; }
      case "C": { const c1 = pt(), c2 = pt(), e = pt(); cubic(cur, pos, c1, c2, e, tol); lastCtrl = c2; pos = e; break; }
      case "S": {
        const c1: Pt = lastCtrl && /[CcSs]/.test(lastCmd) ? [2 * pos[0] - lastCtrl[0], 2 * pos[1] - lastCtrl[1]] : pos;
        const c2 = pt(), e = pt(); cubic(cur, pos, c1, c2, e, tol); lastCtrl = c2; pos = e; break;
      }
      case "Q": { const c = pt(), e = pt(); quad(cur, pos, c, e, tol); lastCtrl = c; pos = e; break; }
      case "T": {
        const c: Pt = lastCtrl && /[QqTt]/.test(lastCmd) ? [2 * pos[0] - lastCtrl[0], 2 * pos[1] - lastCtrl[1]] : pos;
        const e = pt(); quad(cur, pos, c, e, tol); lastCtrl = c; pos = e; break;
      }
      case "A": {
        const rx = sc.number(), ry = sc.number(), rot = sc.number(), la = sc.flag(), sw = sc.flag();
        const e = pt(); arc(cur, pos, rx, ry, rot, la, sw, e, tol); pos = e; lastCtrl = undefined; break;
      }
      case "Z":
        finish(true); pos = start; lastCtrl = undefined;
        cmd = "";
        break;
    }
    lastCmd = cmd || "Z";
  }
  if (cur.length) finish(false);
  return subs;
}

/** Points on an ellipse (closed), flattened to tolerance. */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, tol = 0.5): Pt[] {
  const n = Math.max(12, arcSegments(Math.max(rx, ry), 2 * Math.PI, tol));
  const pts: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const t = (2 * Math.PI * k) / n;
    pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  return pts;
}
