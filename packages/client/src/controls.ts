import { IN_LEFT, IN_RIGHT, IN_LAUNCH, IN_SPECIAL } from "@pinball/sim";

const KEYS: Record<string, number> = {
  KeyZ: IN_LEFT, ShiftLeft: IN_LEFT, ArrowLeft: IN_LEFT,
  Slash: IN_RIGHT, ShiftRight: IN_RIGHT, ArrowRight: IN_RIGHT,
  Space: IN_LAUNCH, Enter: IN_LAUNCH, ArrowDown: IN_LAUNCH,
  KeyX: IN_SPECIAL, ArrowUp: IN_SPECIAL,
};

/** Keyboard + touch + gamepad, merged into one input bitmask. */
export class Controls {
  private keys = 0;
  private touches = new Map<number, number>();

  constructor(target: HTMLElement) {
    addEventListener("keydown", (e) => {
      const b = KEYS[e.code];
      if (b) { this.keys |= b; e.preventDefault(); }
    });
    addEventListener("keyup", (e) => {
      const b = KEYS[e.code];
      if (b) this.keys &= ~b;
    });
    addEventListener("blur", () => { this.keys = 0; this.touches.clear(); });
    const zone = (e: PointerEvent): number => {
      const fx = e.clientX / innerWidth, fy = e.clientY / innerHeight;
      if (fx < 1 / 3) return IN_LEFT;
      if (fx > 2 / 3) return IN_RIGHT;
      return fy > 0.5 ? IN_LAUNCH : IN_SPECIAL;
    };
    target.addEventListener("pointerdown", (e) => { this.touches.set(e.pointerId, zone(e)); });
    const up = (e: PointerEvent) => this.touches.delete(e.pointerId);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }

  read(): number {
    let bits = this.keys;
    for (const b of this.touches.values()) bits |= b;
    for (const pad of navigator.getGamepads?.() ?? []) {
      if (!pad) continue;
      const pressed = (i: number) => pad.buttons[i]?.pressed ?? false;
      if (pressed(4) || pressed(6) || pressed(14)) bits |= IN_LEFT; // LB / LT / d-pad left
      if (pressed(5) || pressed(7) || pressed(15)) bits |= IN_RIGHT; // RB / RT / d-pad right
      if (pressed(0) || pressed(13)) bits |= IN_LAUNCH; // A / d-pad down (TV remotes)
      if (pressed(1) || pressed(2) || pressed(12)) bits |= IN_SPECIAL; // B / X / d-pad up
    }
    return bits;
  }
}
