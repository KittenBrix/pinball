/**
 * Camera: maps table coordinates (mm) to the screen. Render-only: it reads
 * ball positions and never touches the simulation.
 *
 *   fit     whole table on screen (the old fixed view)
 *   follow  tracks the balls at the chosen zoom: leads moving balls a little,
 *           zooms out as far as needed to keep every ball in view (multiball),
 *           and never shows past the table edges when zoomed in
 *
 * zoom is a multiplier over the fit scale (1 = whole table). Follow mode
 * starts at a zoom that shows about FOLLOW_VIEW_HEIGHT mm of table, so small
 * tables look the same in both modes until you zoom in, and tall tables get a
 * readable close-up.
 */
export type CameraMode = "fit" | "follow";

export interface TrackedBall { x: number; y: number; vx: number; vy: number }

const FOLLOW_VIEW_HEIGHT = 1000; // mm of table visible by default in follow mode
const MAX_BALL_PX = 60; // zoom limit: ball radius on screen
const FIT_MARGIN = 0.94; // fraction of the screen the fitted table fills
const LOOKAHEAD_S = 0.12; // lead moving balls by this much of their velocity
const MAX_LOOKAHEAD_MM = 180;
const BALL_MARGIN_MM = 90; // keep this much table around the outermost balls
const KEEP_IN_VIEW = 0.82; // a tracked ball never leaves this central fraction of the view
const POS_RATE = 7; // 1/s: how fast the camera catches up (exponential)
const ZOOM_RATE = 5;
/** screen strip at the top covered by the HUD bar; the view sits below it */
export const TOP_INSET_PX = 48;
const viewW = () => innerWidth;
const viewH = () => Math.max(100, innerHeight - TOP_INSET_PX);

export class Camera {
  mode: CameraMode;
  /** user zoom over the fit scale; used in follow mode */
  zoom: number;
  // current (smoothed) view: centre in table mm, scale in px per mm
  cx: number;
  cy: number;
  scale = 1;
  private snapNext = true;

  constructor(private tableW: number, private tableH: number, private ballR: number, mode?: CameraMode) {
    this.cx = tableW / 2;
    this.cy = tableH / 2;
    this.zoom = this.defaultFollowZoom();
    // auto: follow when the whole table would be too small to read
    this.mode = mode ?? (this.fitScale() * ballR < 6 ? "follow" : "fit");
  }

  fitScale(): number {
    return Math.min(viewW() / this.tableW, viewH() / this.tableH) * FIT_MARGIN;
  }
  maxZoom(): number {
    return Math.max(1, MAX_BALL_PX / (this.ballR * this.fitScale()));
  }
  defaultFollowZoom(): number {
    return Math.min(this.maxZoom(), Math.max(1, this.tableH / FOLLOW_VIEW_HEIGHT));
  }

  /** Multiply the zoom (wheel, +/- keys). Zooming always switches to follow. */
  zoomBy(factor: number): void {
    if (this.mode === "fit") { this.mode = "follow"; this.zoom = 1; }
    this.zoom = Math.min(this.maxZoom(), Math.max(1, this.zoom * factor));
  }
  setMode(mode: CameraMode): void {
    this.mode = mode;
    if (mode === "follow" && this.zoom <= 1.0001) this.zoom = this.defaultFollowZoom();
  }
  toggleMode(): void {
    this.setMode(this.mode === "fit" ? "follow" : "fit");
  }
  /** Jump straight to the target on the next update (new run, table switch). */
  snap(): void {
    this.snapNext = true;
  }

  /** Advance the camera. `home` is where to look when no ball is in play (the launcher). */
  update(dtMs: number, balls: TrackedBall[], home: { x: number; y: number }): void {
    const fit = this.fitScale();
    let tx = this.tableW / 2, ty = this.tableH / 2, ts = fit;

    if (this.mode === "follow") {
      ts = fit * this.zoom;
      if (balls.length === 0) {
        tx = home.x; ty = home.y;
      } else {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const b of balls) {
          const lead = Math.min(1, MAX_LOOKAHEAD_MM / (Math.hypot(b.vx, b.vy) * LOOKAHEAD_S || 1));
          const lx = b.x + b.vx * LOOKAHEAD_S * lead, ly = b.y + b.vy * LOOKAHEAD_S * lead;
          x0 = Math.min(x0, b.x, lx); x1 = Math.max(x1, b.x, lx);
          y0 = Math.min(y0, b.y, ly); y1 = Math.max(y1, b.y, ly);
        }
        tx = (x0 + x1) / 2; ty = (y0 + y1) / 2;
        // zoom out (never past fit) until every ball plus margin fits
        const need = Math.min(viewW() / (x1 - x0 + 2 * BALL_MARGIN_MM), viewH() / (y1 - y0 + 2 * BALL_MARGIN_MM));
        ts = Math.max(fit, Math.min(ts, need));
      }
    }

    if (this.snapNext) {
      this.cx = tx; this.cy = ty; this.scale = ts;
      this.snapNext = false;
    } else {
      const dt = Math.min(dtMs, 100) / 1000;
      const kp = 1 - Math.exp(-POS_RATE * dt), kz = 1 - Math.exp(-ZOOM_RATE * dt);
      this.cx += (tx - this.cx) * kp;
      this.cy += (ty - this.cy) * kp;
      this.scale = Math.exp(Math.log(this.scale) + (Math.log(ts) - Math.log(this.scale)) * kz);
    }

    // hard guarantee: smoothing may lag, but tracked balls stay well inside the view.
    // First zoom out at once if the balls cannot all fit, then move the centre.
    if (this.mode === "follow" && balls.length > 0) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const b of balls) { x0 = Math.min(x0, b.x); x1 = Math.max(x1, b.x); y0 = Math.min(y0, b.y); y1 = Math.max(y1, b.y); }
      const fitAll = Math.min((viewW() * KEEP_IN_VIEW) / (x1 - x0 || 1), (viewH() * KEEP_IN_VIEW) / (y1 - y0 || 1));
      if (this.scale > fitAll) this.scale = Math.max(fit, fitAll);
      const hw = (viewW() / this.scale / 2) * KEEP_IN_VIEW, hh = (viewH() / this.scale / 2) * KEEP_IN_VIEW;
      for (const b of balls) {
        if (b.x < this.cx - hw) this.cx = b.x + hw; else if (b.x > this.cx + hw) this.cx = b.x - hw;
        if (b.y < this.cy - hh) this.cy = b.y + hh; else if (b.y > this.cy + hh) this.cy = b.y - hh;
      }
    }
    this.clampToTable();
  }

  /** Don't show past the table edges; centre an axis that is smaller than the view. */
  private clampToTable(): void {
    const pad = Math.min(this.tableW, this.tableH) * ((1 - FIT_MARGIN) / 2);
    const hw = viewW() / this.scale / 2, hh = viewH() / this.scale / 2;
    const clampAxis = (c: number, half: number, size: number) =>
      half * 2 >= size + 2 * pad ? size / 2 : Math.min(size + pad - half, Math.max(half - pad, c));
    this.cx = clampAxis(this.cx, hw, this.tableW);
    this.cy = clampAxis(this.cy, hh, this.tableH);
  }

  /** Screen position (CSS px) of a table point. */
  toScreen(x: number, y: number): { x: number; y: number } {
    return { x: viewW() / 2 + (x - this.cx) * this.scale, y: TOP_INSET_PX + viewH() / 2 + (y - this.cy) * this.scale };
  }
  /** Container transform for the world. */
  transform(): { scale: number; x: number; y: number } {
    return { scale: this.scale, x: viewW() / 2 - this.cx * this.scale, y: TOP_INSET_PX + viewH() / 2 - this.cy * this.scale };
  }
}
