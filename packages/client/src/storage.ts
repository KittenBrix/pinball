/**
 * Settings, kept in localStorage (game saves live in saves.ts). A record that
 * fails to parse is ignored and defaults are used.
 */
import type { CameraMode } from "./camera.ts";

const KEY_SETTINGS = "pinball.settings.v1";

// ------------------------------------------------------------------ settings

export type Action = "left" | "right" | "launch" | "special" | "pause";
export const ACTIONS: { id: Action; label: string }[] = [
  { id: "left", label: "Left flipper" },
  { id: "right", label: "Right flipper" },
  { id: "launch", label: "Launch" },
  { id: "special", label: "Special" },
  { id: "pause", label: "Pause" },
];
export type Bindings = Record<Action, string[]>; // KeyboardEvent.code values

export const DEFAULT_BINDINGS: Bindings = {
  left: ["KeyZ", "ShiftLeft", "ArrowLeft"],
  right: ["Slash", "ShiftRight", "ArrowRight"],
  launch: ["Space", "Enter", "ArrowDown"],
  special: ["KeyX", "ArrowUp"],
  pause: ["Escape", "KeyP"],
};

/** Play speed: 1 = real time. Below 1 is slow motion for checking fast collisions; above 1 is fast forward. */
export const PLAY_SPEED = { min: 0.1, max: 2, step: 0.1 } as const;
export const clampPlaySpeed = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.round(Math.min(PLAY_SPEED.max, Math.max(PLAY_SPEED.min, v)) / PLAY_SPEED.step) / Math.round(1 / PLAY_SPEED.step) // exact decimal, no 0.30000000000000004
    : 1;

export interface Settings {
  camera: "auto" | CameraMode;
  ballsPerGame: number;
  playSpeed: number;
  showSpeed: boolean;
  logCollisions: boolean;
  bindings: Bindings;
}

export const DEFAULT_SETTINGS: Settings = {
  camera: "auto",
  ballsPerGame: 3,
  playSpeed: 1,
  showSpeed: false,
  logCollisions: false,
  bindings: DEFAULT_BINDINGS,
};

function read<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or disabled: the game still runs, it just won't remember
  }
}

export function loadSettings(): Settings {
  const s = read<Partial<Settings>>(KEY_SETTINGS) ?? {};
  const bindings = { ...DEFAULT_BINDINGS };
  for (const a of ACTIONS) if (Array.isArray(s.bindings?.[a.id])) bindings[a.id] = s.bindings![a.id].filter((c) => typeof c === "string");
  return {
    camera: s.camera === "fit" || s.camera === "follow" ? s.camera : "auto",
    ballsPerGame: s.ballsPerGame === 5 ? 5 : 3,
    playSpeed: clampPlaySpeed(s.playSpeed),
    showSpeed: s.showSpeed === true,
    logCollisions: s.logCollisions === true,
    bindings,
  };
}
export function saveSettings(s: Settings): void {
  write(KEY_SETTINGS, s);
}

/** Human name for a KeyboardEvent.code. */
export function keyName(code: string): string {
  const named: Record<string, string> = {
    Space: "Space", Slash: "/", Backslash: "\\", Comma: ",", Period: ".", Semicolon: ";", Quote: "'",
    BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`",
    ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Escape: "Esc",
    ShiftLeft: "L-Shift", ShiftRight: "R-Shift", ControlLeft: "L-Ctrl", ControlRight: "R-Ctrl", AltLeft: "L-Alt", AltRight: "R-Alt",
  };
  if (named[code]) return named[code];
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
  return code;
}
