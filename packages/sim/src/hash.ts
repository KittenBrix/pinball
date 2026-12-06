/** FNV-1a over int32 words. Deterministic everywhere (uses Math.imul only). */
export function fnv1a(words: ArrayLike<number>, seed = 0x811c9dc5): number {
  let h = seed | 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]! | 0;
    h = Math.imul(h ^ (w & 0xff), 0x01000193);
    h = Math.imul(h ^ ((w >>> 8) & 0xff), 0x01000193);
    h = Math.imul(h ^ ((w >>> 16) & 0xff), 0x01000193);
    h = Math.imul(h ^ (w >>> 24), 0x01000193);
  }
  return h >>> 0;
}

export function hashInts(words: ArrayLike<number>): string {
  return fnv1a(words).toString(16).padStart(8, "0");
}
