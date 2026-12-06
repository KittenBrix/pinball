/**
 * Attract mode: a simple autopilot that plays a table behind the title screen
 * and menus. It flips when a ball comes near a flipper and relaunches when
 * the table is empty. Not recorded, never saved.
 */
import { Simulation, compileTable, IN_LAUNCH, BALL_STRIDE, B_ACTIVE, B_X, B_Y, B_VY, toFloat, type TableDef } from "@pinball/sim";

const RELAUNCH_TICKS = 90;

export class Attract {
  readonly sim: Simulation;
  private idle = 0;
  private held = new Map<number, number>(); // flipper index -> ticks left to hold

  constructor(def: TableDef, seed = 12345) {
    this.sim = new Simulation(compileTable(def), seed, 1);
  }

  /** Input for the next tick. */
  input(): number {
    const st = this.sim.state, L = this.sim.layout, def = this.sim.table.def;
    let bits = 0, any = false;
    for (let b = 0; b < L.maxBalls; b++) {
      const o = L.balls + b * BALL_STRIDE;
      if (!st[o + B_ACTIVE]) continue;
      any = true;
      const x = toFloat(st[o + B_X]!), y = toFloat(st[o + B_Y]!), vy = toFloat(st[o + B_VY]!);
      def.flippers.forEach((f, i) => {
        // ball falling towards the flipper, within reach of its blade
        const reach = f.length + 25;
        const dx = x - f.x, dy = y - f.y;
        if (vy > 0 && dy > -reach * 0.6 && dy < reach * 0.6 && Math.hypot(dx, dy) < reach) this.held.set(i, 14);
      });
    }
    for (const [i, left] of this.held) {
      bits |= def.flippers[i]!.button;
      if (left <= 1) this.held.delete(i); else this.held.set(i, left - 1);
    }
    if (any) this.idle = 0;
    else if (++this.idle >= RELAUNCH_TICKS) { bits |= IN_LAUNCH; this.idle = 0; }
    return bits;
  }

  step(): void {
    this.sim.step([this.input()]);
  }
}
