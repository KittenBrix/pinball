/** Authoring-time geometry (plain floats). Never imported by the sim. */
export type Pt = [number, number];

/** 2D affine matrix [a b c d e f]: x' = a*x + c*y + e, y' = b*x + d*y + f (SVG convention). */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function apply(m: Mat, p: Pt): Pt {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

/** Uniform scale factor of a matrix (for radii). */
export function scaleOf(m: Mat): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

export const translate = (x: number, y = 0): Mat => [1, 0, 0, 1, x, y];
export const scale = (x: number, y = x): Mat => [x, 0, 0, y, 0, 0];
export function rotate(deg: number, cx = 0, cy = 0): Mat {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return mul(mul(translate(cx, cy), [c, s, -s, c, 0, 0]), translate(-cx, -cy));
}

/** Parse an SVG transform attribute. */
export function parseTransform(src: string | undefined): Mat {
  let m = IDENTITY;
  if (!src) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (let match; (match = re.exec(src)); ) {
    const v = (match[2]!.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    let t: Mat;
    switch (match[1]) {
      case "matrix": t = [v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!]; break;
      case "translate": t = translate(v[0] ?? 0, v[1] ?? 0); break;
      case "scale": t = scale(v[0] ?? 1, v[1] ?? v[0] ?? 1); break;
      case "rotate": t = rotate(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0); break;
      case "skewX": t = [1, 0, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      default: t = [1, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    }
    m = mul(m, t);
  }
  return m;
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Segments needed so a circular arc of radius r deviates < tol from its chords. */
export function arcSegments(r: number, sweepRad: number, tol: number): number {
  if (r <= tol) return Math.max(1, Math.ceil(Math.abs(sweepRad) / (Math.PI / 2)));
  const step = 2 * Math.acos(1 - tol / r);
  return Math.min(1024, Math.max(1, Math.ceil(Math.abs(sweepRad) / step)));
}

/** Drop consecutive duplicates (and a closing duplicate for closed paths). */
export function cleanPoints(pts: Pt[], closed: boolean, eps = 1e-6): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1]!, p) > eps) out.push(p);
  if (closed && out.length > 1 && dist(out[0]!, out[out.length - 1]!) <= eps) out.pop();
  return out;
}
