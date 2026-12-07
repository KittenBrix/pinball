/**
 * Menu screens as an HTML overlay above the table.
 *
 * A screen is a title plus a list of items. Navigation:
 *   keyboard  ↑/↓ move · ←/→ change a value · Enter/Space choose · Esc/Backspace back
 *   gamepad   d-pad move/change · A choose · B back
 *   mouse     hover to focus, click to choose · touch: tap (on a ◀ value ▶ row, tap the left or right half)
 * Screens with their own input (initials entry, key capture) handle keys first via onKey.
 */
export interface MenuItem {
  label: string | (() => string);
  /** right-hand value, e.g. "On" / "3 balls" */
  value?: () => string;
  hint?: string;
  disabled?: boolean | (() => boolean);
  onSelect?: () => void;
  /** ← / → (dir -1 / +1); items with onChange show arrows around their value */
  onChange?: (dir: -1 | 1) => void;
}

export interface Screen {
  id: string;
  title: string;
  subtitle?: string | (() => string);
  items?: MenuItem[];
  /** extra content between the subtitle and the items */
  body?: () => HTMLElement;
  footer?: string;
  /** Esc / B / Backspace. Omit to make back do nothing. */
  onBack?: () => void;
  /** Return true if the key was handled. Runs before menu navigation. */
  onKey?: (e: KeyboardEvent) => boolean;
  /** Gamepad button edge (standard mapping index). Return true if handled. */
  onPad?: (button: number) => boolean;
  /** Panel style: "panel" (default) or "title" (big, no box). */
  variant?: "panel" | "title";
  /** focus this item index when shown */
  focus?: number;
  /** called whenever the focused item changes (and when the screen is shown) */
  onFocus?: (index: number) => void;
}

const resolve = <T,>(v: T | (() => T)): T => (typeof v === "function" ? (v as () => T)() : v);
const isDisabled = (it: MenuItem) => resolve(it.disabled ?? false);

export class UI {
  private root: HTMLElement;
  private screen: Screen | null = null;
  private focus = 0;
  private notified = -1; // last focus index reported to onFocus
  private padPrev: boolean[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    addEventListener("keydown", (e) => this.key(e), true);
    const poll = () => { this.pollPad(); requestAnimationFrame(poll); };
    requestAnimationFrame(poll);
  }

  get visible(): boolean { return this.screen !== null; }
  get current(): Screen | null { return this.screen; }

  show(screen: Screen): void {
    this.screen = screen;
    const items = screen.items ?? [];
    this.focus = screen.focus ?? 0;
    this.notified = -1;
    if (items.length && isDisabled(items[this.focus]!)) this.move(1);
    this.render();
  }

  hide(): void {
    this.screen = null;
    this.root.replaceChildren();
    this.root.classList.remove("open");
  }

  /** Re-render the current screen (after a value changed). */
  refresh(): void {
    if (this.screen) this.render();
  }

  private render(): void {
    const s = this.screen!;
    if (this.notified !== this.focus) {
      this.notified = this.focus;
      s.onFocus?.(this.focus);
      if (this.screen !== s) return; // onFocus switched screens
    }
    this.root.classList.add("open");
    const panel = el("div", `ui-panel ${s.variant ?? "panel"}`);
    panel.dataset.screen = s.id;
    panel.append(el("h1", "ui-title", s.title));
    if (s.subtitle) panel.append(el("p", "ui-subtitle", resolve(s.subtitle)));
    if (s.body) panel.append(s.body());
    const items = s.items ?? [];
    if (items.length) {
      const list = el("div", "ui-items");
      items.forEach((it, i) => {
        const row = el("button", "ui-item");
        row.type = "button";
        if (i === this.focus) row.classList.add("focus");
        if (isDisabled(it)) row.classList.add("disabled");
        row.append(el("span", "ui-label", resolve(it.label)));
        if (it.value) {
          const v = it.value();
          row.append(el("span", "ui-value", it.onChange ? `◀ ${v} ▶` : v));
        }
        row.addEventListener("pointerenter", () => { if (!isDisabled(it) && this.focus !== i) { this.focus = i; this.render(); } });
        row.addEventListener("click", (ev) => {
          if (isDisabled(it)) return;
          this.focus = i;
          // a value item (no onSelect) on touch or mouse: tap the left half for ◀, the right half for ▶.
          // Keyboard/gamepad activation has detail 0 and simply cycles forward, as before.
          if (!it.onSelect && it.onChange && ev.detail > 0) {
            const r = row.getBoundingClientRect();
            this.change(ev.clientX < r.left + r.width / 2 ? -1 : 1);
            return;
          }
          this.choose(); // a value item without onSelect cycles forward
        });
        list.append(row);
      });
      panel.append(list);
      const hint = items[this.focus]?.hint;
      panel.append(el("p", "ui-hint", hint ?? ""));
    }
    if (s.footer) panel.append(el("p", "ui-footer", s.footer));
    this.root.replaceChildren(panel);
    // a text field on the screen keeps the keyboard; otherwise the focused item does
    const field = this.root.querySelector("input[data-autofocus]") as HTMLInputElement | null;
    if (field) { field.focus({ preventScroll: true }); field.setSelectionRange(field.value.length, field.value.length); }
    else (this.root.querySelector(".ui-item.focus") as HTMLElement | null)?.focus({ preventScroll: true });
  }

  private move(dir: number): void {
    const items = this.screen?.items ?? [];
    if (!items.length) return;
    for (let k = 0; k < items.length; k++) {
      this.focus = (this.focus + dir + items.length) % items.length;
      if (!isDisabled(items[this.focus]!)) break;
    }
  }

  private choose(): void {
    const it = this.screen?.items?.[this.focus];
    if (!it || isDisabled(it)) return;
    if (it.onSelect) it.onSelect();
    else if (it.onChange) it.onChange(1);
    // the handler may have shown another screen or hidden the UI
    if (this.screen) this.render();
  }

  private change(dir: -1 | 1): void {
    const it = this.screen?.items?.[this.focus];
    if (it?.onChange && !isDisabled(it)) { it.onChange(dir); this.render(); }
  }

  private back(): void {
    this.screen?.onBack?.();
  }

  private key(e: KeyboardEvent): void {
    const s = this.screen;
    if (!s) return;
    if (s.onKey?.(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // typing in a text field: only Enter / Esc / ↑↓ act on the menu, everything else is text
    if (e.target instanceof HTMLInputElement) {
      e.stopImmediatePropagation(); // keep typed keys away from the game and camera
      if (e.code === "Enter" || e.code === "NumpadEnter") { e.preventDefault(); if (!e.repeat) this.choose(); }
      else if (e.code === "Escape") { e.preventDefault(); this.back(); }
      else if (e.code === "ArrowUp" || e.code === "ArrowDown") { e.preventDefault(); this.move(e.code === "ArrowUp" ? -1 : 1); this.render(); }
      return;
    }
    let handled = true;
    switch (e.code) {
      case "ArrowUp": case "KeyW": this.move(-1); this.render(); break;
      case "ArrowDown": case "KeyS": this.move(1); this.render(); break;
      case "ArrowLeft": case "KeyA": this.change(-1); break;
      case "ArrowRight": case "KeyD": this.change(1); break;
      case "Enter": case "Space": case "NumpadEnter": if (!e.repeat) this.choose(); break;
      case "Escape": case "Backspace": if (!e.repeat) this.back(); break;
      default: handled = false;
    }
    // menus own the keyboard while open: keep keys away from the game and the camera
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
  }

  private pollPad(): void {
    const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p);
    if (!pad) return;
    const now = pad.buttons.map((b) => b.pressed);
    const edge = (i: number) => now[i] && !this.padPrev[i];
    if (this.screen) {
      for (let i = 0; i < now.length; i++) if (edge(i) && this.screen.onPad?.(i)) { this.padPrev = now; return; }
      if (edge(12)) { this.move(-1); this.render(); }
      else if (edge(13)) { this.move(1); this.render(); }
      else if (edge(14)) this.change(-1);
      else if (edge(15)) this.change(1);
      else if (edge(0) || edge(9)) this.choose();
      else if (edge(1)) this.back();
    }
    this.padPrev = now;
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
