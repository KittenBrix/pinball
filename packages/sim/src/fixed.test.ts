import { describe, it, expect } from "vitest";
import { fx, fmul, fdiv, fsqrt, fsin, fcos, isqrt, TURN, toFloat, deg } from "./fixed.ts";

describe("fixed-point", () => {
  it("multiplies exactly with floor rounding", () => {
    expect(fmul(fx(1.5), fx(2))).toBe(fx(3));
    expect(fmul(fx(-1.5), fx(2))).toBe(fx(-3));
    // compare against BigInt reference on awkward values
    const vals = [1, -1, 65535, -65536, 123456789, -987654321, 0x7fffffff, -0x80000000, 5, 77777];
    for (const a of vals) for (const b of vals) {
      const ref = Number(BigInt.asIntN(32, (BigInt(a) * BigInt(b)) >> 16n));
      expect(fmul(a, b)).toBe(ref);
    }
  });
  it("divides", () => {
    expect(fdiv(fx(3), fx(2))).toBe(fx(1.5));
    expect(fdiv(fx(-3), fx(2))).toBe(fx(-1.5));
  });
  it("integer sqrt is exact floor", () => {
    for (const n of [0, 1, 2, 3, 4, 15, 16, 17, 2 ** 40 - 1, 2 ** 40, 2 ** 52 + 12345]) {
      const r = isqrt(n);
      expect(r * r <= n && (r + 1) * (r + 1) > n).toBe(true);
    }
    expect(fsqrt(fx(4))).toBe(fx(2));
  });
  it("table trig is close to Math.sin and symmetric", () => {
    for (let a = 0; a < TURN; a += 97) {
      expect(Math.abs(toFloat(fsin(a)) - Math.sin((a / TURN) * 2 * Math.PI))).toBeLessThan(2e-4);
      expect(Math.abs(toFloat(fcos(a)) - Math.cos((a / TURN) * 2 * Math.PI))).toBeLessThan(2e-4);
    }
    expect(fsin(deg(90))).toBe(fx(1));
    expect(fsin(deg(-90))).toBe(fx(-1));
  });
});
