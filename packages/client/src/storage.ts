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

export interface Settings {
  camera: "auto" | CameraMode;
  ballsPerGame: number;
  showSpeed: boolean;
  logCollisions: boolean;
  bindings: Bindings;
}

export const DEFAULT_SETTINGS: Settings = {
  camera: "auto",
  ballsPerGame: 3,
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
