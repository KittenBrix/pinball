import { describe, it, expect } from "vitest";
import { clampPlaySpeed, PLAY_SPEED } from "./storage.ts";

describe("play speed", () => {
  it("keeps values in range and on 0.1 steps", () => {
    expect(clampPlaySpeed(1)).toBe(1);
    expect(clampPlaySpeed(0)).toBe(PLAY_SPEED.min);
    expect(clampPlaySpeed(9)).toBe(PLAY_SPEED.max);
    expect(clampPlaySpeed(0.30000000004)).toBe(0.3);
    expect(clampPlaySpeed(0.7 + 0.1 + 0.1)).toBe(0.9);
  });
  it("falls back to real time for junk", () => {
    expect(clampPlaySpeed(undefined)).toBe(1);
    expect(clampPlaySpeed("fast")).toBe(1);
    expect(clampPlaySpeed(NaN)).toBe(1);
  });
});
