import { IN_LEFT, IN_RIGHT, IN_LAUNCH, IN_SPECIAL } from "@pinball/sim";
import type { Bindings } from "./storage.ts";

const ACTION_BITS: Record<Exclude<keyof Bindings, "pause">, number> = {
  left: IN_LEFT, right: IN_RIGHT, launch: IN_LAUNCH, special: IN_SPECIAL,
};

/** Keyboard + touch + gamepad, merged into one input bitmask. Keys come from the player's bindings. */
export class Controls {
  private keys = 0;
  /** bits pressed since the last read: a tap shorter than one tick still counts once */
  private latched = 0;
  private touches = new Map<number, number>();
  private keyBits = new Map<string, number>();
  /** bits held when input was (re)enabled: ignored until released, so the key that picked "Resume" doesn't launch */
  private suppressed = 0;
  /** while false (menus open), nothing reaches the game */
  enabled = false;

  constructor(target: HTMLElement, bindings: Bindings) {
    this.setBindings(bindings);
    addEventListener("keydown", (e) => {
      const b = this.keyBits.get(e.code);
      if (!b) return;
      this.keys |= b;
      if (!e.repeat) this.latched |= b;
      if (this.enabled) e.preventDefault();
    });
    addEventListener("keyup", (e) => {
      const b = this.keyBits.get(e.code);
      if (b) this.keys &= ~b;
    });
    addEventListener("blur", () => { this.keys = 0; this.touches.clear(); });
    const zone = (e: PointerEvent): number => {
      const fx = e.clientX / innerWidth, fy = e.clientY / innerHeight;
      if (fx < 1 / 3) return IN_LEFT;
      if (fx > 2 / 3) return IN_RIGHT;
      return fy > 0.5 ? IN_LAUNCH : IN_SPECIAL;
    };
    target.addEventListener("pointerdown", (e) => { const b = zone(e); this.touches.set(e.pointerId, b); this.latched |= b; });
    const up = (e: PointerEvent) => this.touches.delete(e.pointerId);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  }

  setBindings(bindings: Bindings): void {
    this.keyBits.clear();
    for (const [action, bit] of Object.entries(ACTION_BITS)) {
      for (const code of bindings[action as keyof typeof ACTION_BITS]) this.keyBits.set(code, (this.keyBits.get(code) ?? 0) | bit);
    }
  }

  /** Turn game input on/off. Anything held at the moment it turns on is ignored until released. */
  setEnabled(on: boolean): void {
    this.enabled = on;
    this.latched = 0;
    if (on) this.suppressed = this.raw();
  }

  private raw(): number {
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

  read(): number {
    if (!this.enabled) return 0;
    const held = this.raw();
    this.suppressed &= held; // released bits stop being suppressed
    const bits = (held | this.latched) & ~this.suppressed;
    this.latched = 0;
    return bits;
  }
}
