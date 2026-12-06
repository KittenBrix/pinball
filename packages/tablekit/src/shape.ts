import { type Pt, type Mat, apply, scaleOf, translate, rotate, scale, mul, cleanPoints } from "./geom.ts";
import { parsePath, ellipsePoints, type Subpath } from "./path.ts";

export interface ShapeMeta {
  id?: string;
  /** SVG tag it came from, if any */
  tag?: string;
  /** all SVG attributes, including data-* */
  attrs?: Record<string, string>;
  /** for circles/ellipses: true centre and (average) radius after transforms */
  circle?: { cx: number; cy: number; r: number };
  /** for lines: the endpoints after transforms */
  line?: [Pt, Pt];
}

/**
 * A 2D shape made of one or more flattened subpaths (polylines/polygons),
 * in table millimetres. Immutable: transforms return new shapes.
 */
export class Shape {
  constructor(readonly subpaths: Subpath[], readonly meta: ShapeMeta = {}) {}

  // ------------------------------------------------------------ factories
  static polygon(points: Pt[], meta?: ShapeMeta): Shape {
    return new Shape([{ points: cleanPoints(points, true), closed: true }], meta);
  }
  static polyline(points: Pt[], meta?: ShapeMeta): Shape {
    return new Shape([{ points: cleanPoints(points, false), closed: false }], meta);
  }
  static line(a: Pt, b: Pt): Shape {
    return new Shape([{ points: [a, b], closed: false }], { line: [a, b] });
  }
  static rect(x: number, y: number, w: number, h: number): Shape {
    return Shape.polygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  }
  static circle(cx: number, cy: number, r: number, tol = 0.5): Shape {
    return new Shape([{ points: ellipsePoints(cx, cy, r, r, tol), closed: true }], { circle: { cx, cy, r } });
  }
  static ellipse(cx: number, cy: number, rx: number, ry: number, tol = 0.5): Shape {
    return new Shape([{ points: ellipsePoints(cx, cy, rx, ry, tol), closed: true }], { circle: { cx, cy, r: (rx + ry) / 2 } });
  }
  /** Regular polygon with n sides. */
  static regular(n: number, cx: number, cy: number, r: number, rotationDeg = 0): Shape {
    const pts: Pt[] = [];
    for (let k = 0; k < n; k++) {
      const a = ((rotationDeg + (360 * k) / n) * Math.PI) / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return Shape.polygon(pts);
  }
  /** From SVG path data, e.g. Shape.path("M0 0 L100 0 Q150 50 100 100 Z"). */
  static path(d: string, tol = 0.5): Shape {
    return new Shape(parsePath(d, tol));
  }

  // ------------------------------------------------------------ queries
  /** Points of the first (usually only) subpath. */
  get points(): Pt[] {
    return this.subpaths[0]?.points ?? [];
  }
  get closed(): boolean {
    return this.subpaths[0]?.closed ?? false;
  }
  bbox(): { x0: number; y0: number; x1: number; y1: number } {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of this.subpaths) for (const [x, y] of s.points) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    return { x0, y0, x1, y1 };
  }
  /** Circle centre if known, otherwise the bounding-box centre. */
  center(): Pt {
    if (this.meta.circle) return [this.meta.circle.cx, this.meta.circle.cy];
    const b = this.bbox();
    return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  }
  /** Largest distance from centre to any point. */
  radius(): number {
    if (this.meta.circle) return this.meta.circle.r;
    const [cx, cy] = this.center();
    let r = 0;
    for (const s of this.subpaths) for (const [x, y] of s.points) r = Math.max(r, Math.hypot(x - cx, y - cy));
    return r;
  }

  // ------------------------------------------------------------ transforms
  transform(m: Mat): Shape {
    const meta: ShapeMeta = { ...this.meta };
    if (meta.circle) {
      const [cx, cy] = apply(m, [meta.circle.cx, meta.circle.cy]);
      meta.circle = { cx, cy, r: meta.circle.r * scaleOf(m) };
    }
    if (meta.line) meta.line = [apply(m, meta.line[0]), apply(m, meta.line[1])];
    const flips = m[0] * m[3] - m[1] * m[2] < 0;
    return new Shape(this.subpaths.map((s) => {
      const pts = s.points.map((p) => apply(m, p));
      return { points: flips ? pts.reverse() : pts, closed: s.closed };
    }), meta);
  }
  translate(x: number, y: number): Shape { return this.transform(translate(x, y)); }
  rotate(deg: number, cx?: number, cy?: number): Shape {
    const [px, py] = cx === undefined ? this.center() : [cx, cy ?? 0];
    return this.transform(rotate(deg, px, py));
  }
  scale(sx: number, sy = sx, about?: Pt): Shape {
    const [px, py] = about ?? this.center();
    return this.transform(mul(mul(translate(px, py), scale(sx, sy)), translate(-px, -py)));
  }
  /** Mirror left/right across x = axisX (e.g. tableWidth/2 for symmetric tables). */
  mirrorX(axisX: number): Shape {
    return this.transform([-1, 0, 0, 1, 2 * axisX, 0]);
  }
  withId(id: string): Shape {
    return new Shape(this.subpaths, { ...this.meta, id });
  }
}
