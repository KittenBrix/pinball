/**
 * xorshift32 PRNG. Its whole state is one int32 stored inside the sim state,
 * so it is saved, restored and rolled back with everything else.
 * Anyone holding the seed and inputs can predict every roll: by design, that
 * is what makes replays verifiable.
 */
export function nextRng(s: number): number {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return s | 0;
}

/** Ensure a non-zero seed (xorshift's only bad state). */
export function seedRng(seed: number): number {
  const s = seed | 0;
  return s === 0 ? 0x6d2b79f5 : s;
}

/** Uniform integer in [0, n) from an rng output. n must be < 2^31. */
export function rngRange(r: number, n: number): number {
  return (r >>> 0) % n;
}
