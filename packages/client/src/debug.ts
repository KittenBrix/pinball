/**
 * Debug output for tuning and automated tests:
 *   speed overlay  per-ball speed, cap, peak (top-left)
 *   console logs   [speed] once per sim second, [hit] per collision, [launch] per launch
 * Both are off by default; Settings or ?debug=1 turn them on.
 */
import {
  TICK_RATE, STEP_RATE, BALL_STRIDE, B_ACTIVE, B_VX, B_VY, toFloat, type Simulation, type SimEvent, type TableDef,
} from "@pinball/sim";

const SPEED_TOLERANCE = 0.5; // mm/s of fixed-point rounding slack
const mmps = (v: number) => toFloat(v) * STEP_RATE;

export class DebugTools {
  showSpeed = false;
  logCollisions = false;
  private sim!: Simulation;
  private cap = 0;
  private segmentWall: string[] = [];
  private windowMax = 0;
  private windowTicks = 0;
  private windowOverTicks = 0;
  private allTimeMax = 0;
  private overCount = 0;

  constructor(private overlay: HTMLElement) {}

  /** Start tracking a (new) run. */
  attach(sim: Simulation, def: TableDef): void {
    this.sim = sim;
    this.cap = toFloat(sim.table.maxSpeed) * STEP_RATE;
    this.segmentWall = [];
    def.walls.forEach((w, i) => {
      const n = w.closed ? w.points.length : w.points.length - 1;
      for (let k = 0; k < n; k++) this.segmentWall.push(w.id ?? `wall-${i}`);
    });
    this.windowMax = this.windowTicks = this.windowOverTicks = this.allTimeMax = this.overCount = 0;
  }

  private speeds(): (number | null)[] {
    const L = this.sim.layout, st = this.sim.state, out: (number | null)[] = [];
    for (let b = 0; b < L.maxBalls; b++) {
      const o = L.balls + b * BALL_STRIDE;
      out.push(st[o + B_ACTIVE] ? Math.hypot(toFloat(st[o + B_VX]!), toFloat(st[o + B_VY]!)) * STEP_RATE : null);
    }
    return out;
  }

  /** Call after every sim tick. */
  afterTick(): void {
    if (!this.showSpeed && !this.logCollisions) return;
    let anyOver = false;
    for (const v of this.speeds()) {
      if (v === null) continue;
      if (v > this.windowMax) this.windowMax = v;
      if (v > this.cap + SPEED_TOLERANCE) anyOver = true;
    }
    if (anyOver) this.windowOverTicks++;
    if (++this.windowTicks < TICK_RATE) return;
    const over = this.windowMax > this.cap + SPEED_TOLERANCE;
    if (over) this.overCount++;
    this.allTimeMax = Math.max(this.allTimeMax, this.windowMax);
    if (this.logCollisions) {
      console.log(`[speed] tick=${this.sim.tick} max=${this.windowMax.toFixed(1)} cap=${this.cap.toFixed(1)} over=${over} overMs=${Math.round((this.windowOverTicks * 1000) / TICK_RATE)}`);
    }
    this.windowMax = this.windowTicks = this.windowOverTicks = 0;
  }

  event(e: SimEvent): void {
    if (!this.logCollisions) return;
    if (e.type === "hit") {
      const after = mmps(e.after);
      const target = e.kind === "wall" ? this.segmentWall[e.index] ?? `wall-seg-${e.index}` : `${e.kind}-${e.index + 1}`;
      console.log(`[hit] tick=${e.tick} ball=${e.ball + 1} kind=${e.kind} target=${target} impact=${mmps(e.impact).toFixed(1)} before=${mmps(e.before).toFixed(1)} after=${after.toFixed(1)} over=${after > this.cap + SPEED_TOLERANCE}`);
    } else if (e.type === "launch") {
      console.log(`[launch] tick=${e.tick} ball=${e.ball + 1} speed=${mmps(e.speed).toFixed(1)} over=${mmps(e.speed) > this.cap + SPEED_TOLERANCE}`);
    }
  }

  /** Call once per frame. */
  draw(): void {
    this.overlay.hidden = !this.showSpeed;
    if (!this.showSpeed) return;
    const lines = this.speeds().map((v, b) => {
      if (v === null) return `ball ${b + 1}:      -`;
      const txt = `ball ${b + 1}: ${v.toFixed(0).padStart(6)} mm/s`;
      return v > this.cap + SPEED_TOLERANCE ? `<span class="over">${txt}</span>` : txt;
    });
    lines.push(`cap:    ${this.cap.toFixed(0).padStart(6)} mm/s`, `peak:   ${this.allTimeMax.toFixed(0).padStart(6)} mm/s`, `seconds over cap: ${this.overCount}`);
    this.overlay.innerHTML = lines.join("\n");
  }
}
