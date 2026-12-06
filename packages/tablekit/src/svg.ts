/**
 * Minimal, dependency-free SVG reader (works in Node and browsers).
 *
 * Supports: path, rect (no rounded corners), circle, ellipse, line, polygon,
 * polyline, nested <g> with transforms. Ignores <defs>, <clipPath>, <mask>,
 * <symbol>, <style>, <text>. <use> is not supported (ungroup/unlink clones in
 * your editor).
 *
 * Convention: 1 SVG user unit = 1 mm of table. Set the document's viewBox to
 * "0 0 <tableWidth> <tableHeight>". Give elements an `id` to reference them
 * from code, and optionally data-* attributes for roles (see roles.ts).
 */
import { type Mat, IDENTITY, mul, parseTransform, translate, type Pt } from "./geom.ts";
import { Shape } from "./shape.ts";
import { parsePath, ellipsePoints } from "./path.ts";

export interface SvgDoc {
  width: number;
  height: number;
  /** every shape, in document order */
  shapes: Shape[];
  /** shapes that have an id */
  byId: Map<string, Shape>;
  /** get a shape by id or throw a helpful error */
  get(id: string): Shape;
}

const SKIP_CONTAINERS = new Set(["defs", "clipPath", "mask", "symbol", "style", "text", "title", "desc", "metadata", "marker", "pattern", "linearGradient", "radialGradient", "filter"]);

function attrsOf(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m; (m = re.exec(src)); ) out[m[1]!] = (m[2] ?? m[3] ?? "").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return out;
}

const num = (v: string | undefined, d = 0): number => (v === undefined || v === "" ? d : parseFloat(v));

function pointsAttr(v: string | undefined): Pt[] {
  const n = (v ?? "").match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
  const pts: Pt[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i]!, n[i + 1]!]);
  return pts;
}

function elementShape(tag: string, a: Record<string, string>, tol: number): Shape | undefined {
  const meta = { id: a.id, tag, attrs: a };
  switch (tag) {
    case "path": return new Shape(parsePath(a.d ?? "", tol), meta);
    case "rect": {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      return new Shape(Shape.rect(x, y, w, h).subpaths, meta);
    }
    case "circle": {
      const cx = num(a.cx), cy = num(a.cy), r = num(a.r);
      return new Shape([{ points: ellipsePoints(cx, cy, r, r, tol), closed: true }], { ...meta, circle: { cx, cy, r } });
    }
    case "ellipse": {
      const cx = num(a.cx), cy = num(a.cy), rx = num(a.rx), ry = num(a.ry);
      return new Shape([{ points: ellipsePoints(cx, cy, rx, ry, tol), closed: true }], { ...meta, circle: { cx, cy, r: (rx + ry) / 2 } });
    }
    case "line": {
      const p1: Pt = [num(a.x1), num(a.y1)], p2: Pt = [num(a.x2), num(a.y2)];
      return new Shape([{ points: [p1, p2], closed: false }], { ...meta, line: [p1, p2] });
    }
    case "polygon": return new Shape([{ points: pointsAttr(a.points), closed: true }], meta);
    case "polyline": return new Shape([{ points: pointsAttr(a.points), closed: false }], meta);
    default: return undefined;
  }
}

export function parseSvg(text: string, tol = 0.5): SvgDoc {
  const src = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");
  const tagRe = /<(\/?)([a-zA-Z][\w:.-]*)([^>]*?)(\/?)>/g;
  const stack: { tag: string; m: Mat; skip: boolean }[] = [];
  let m: Mat = IDENTITY, skip = false;
  let width = 0, height = 0;
  const shapes: Shape[] = [];
  for (let t; (t = tagRe.exec(src)); ) {
    const [, closing, rawTag, attrSrc, selfClose] = t;
    const tag = rawTag!.replace(/^svg:/, "");
    if (closing) {
      const top = stack.pop();
      if (top) { m = top.m; skip = top.skip; }
      continue;
    }
    const a = attrsOf(attrSrc!);
    if (tag === "svg" && stack.length === 0) {
      const vb = a.viewBox?.split(/[\s,]+/).map(Number);
      width = vb?.[2] ?? num(a.width);
      height = vb?.[3] ?? num(a.height);
      if (vb && (vb[0] !== 0 || vb[1] !== 0)) m = mul(m, translate(-vb[0]!, -vb[1]!));
    }
    const local = mul(m, parseTransform(a.transform));
    const childSkip: boolean = skip || SKIP_CONTAINERS.has(tag) || a.display === "none";
    if (!childSkip) {
      if (tag === "use") throw new Error(`svg: <use> is not supported (element ${a.id ?? "?"}): unlink clones in your editor`);
      const shape = elementShape(tag, a, tol);
      if (shape && shape.subpaths.length) shapes.push(shape.transform(local));
    }
    if (!selfClose) {
      stack.push({ tag, m, skip });
      m = local;
      skip = childSkip;
    }
  }
  const byId = new Map<string, Shape>();
  for (const s of shapes) if (s.meta.id) {
    if (byId.has(s.meta.id)) throw new Error(`svg: duplicate id "${s.meta.id}"`);
    byId.set(s.meta.id, s);
  }
  return {
    width, height, shapes, byId,
    get(id: string): Shape {
      const s = byId.get(id);
      if (!s) throw new Error(`svg: no shape with id "${id}" (have: ${[...byId.keys()].join(", ") || "none"})`);
      return s;
    },
  };
}
