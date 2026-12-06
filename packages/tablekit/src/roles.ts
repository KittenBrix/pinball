/**
 * Declarative roles in SVG: tag elements in your editor (Inkscape: XML editor,
 * Illustrator/Figma: export ids + edit attributes) and they become table parts
 * with no code:
 *
 *   <path    data-role="wall"   data-restitution="0.8" data-layers="0" d="..."/>
 *   <polygon data-role="zone"   data-slope="90,600" data-when="cycle:2,2" points="..."/>
 *   <circle  data-role="zone"   data-magnet="3000" data-when="button:special"/>
 *   <rect    data-role="zone"   data-friction="0.6"/>
 *   <rect    data-role="zone"   data-score="50" data-xp="5"/>          (rollover)
 *   <rect    data-role="zone"   data-set-layer="1" data-enter-dir="-90"/> (one-way: only balls moving up)
 *   <path    data-role="drain"/>
 *   <circle  data-role="bumper" data-kick="900" data-score="100" data-xp="10"/>
 *   <circle  data-role="post"/>
 *   <line    data-role="flipper" data-swing="-55" data-button="left"/>  (x1,y1 = pivot)
 *   <circle  data-role="puncher" data-impulse="0,-3200" data-cooldown="1.5"/>
 *   <circle  data-role="launcher" data-speed="3600"/>
 *
 * Code can still add to or override anything after applySvgRoles().
 */
import type { Pt } from "./geom.ts";
import type { SvgDoc } from "./svg.ts";
import type { TableBuilder, When, ButtonName, ZoneOptions } from "./builder.ts";

const nums = (v: string): number[] => v.split(/[\s,]+/).filter(Boolean).map(Number);
const num = (v: string | undefined): number | undefined => (v === undefined ? undefined : Number(v));
const layersOf = (v: string | undefined): number[] | undefined => (v === undefined ? undefined : nums(v));
const pt = (v: string | undefined): Pt | undefined => {
  if (v === undefined) return undefined;
  const [x, y] = nums(v);
  return [x ?? 0, y ?? 0];
};

/** "always" | "cycle:on,off[,phase]" (seconds) | "button:special[,player]" */
export function parseWhen(v: string | undefined): When | undefined {
  if (!v || v === "always") return undefined;
  const [kind, args = ""] = v.split(":");
  if (kind === "cycle") {
    const [on, off, phase] = nums(args);
    return { on: on ?? 1, off: off ?? 1, phase };
  }
  if (kind === "button") {
    const [b, p] = args.split(",");
    const button = /^\d+$/.test(b ?? "") ? Number(b) : (b as ButtonName);
    return { button, player: p ? Number(p) : 0 };
  }
  throw new Error(`data-when: unknown value "${v}"`);
}

function zoneOptions(a: Record<string, string>): ZoneOptions {
  const o: ZoneOptions = { id: a.id, when: parseWhen(a["data-when"]) };
  if (a["data-force"]) o.force = pt(a["data-force"]);
  if (a["data-slope"]) { const [angleDeg, strength] = nums(a["data-slope"]); o.slope = { angleDeg: angleDeg!, strength: strength! }; }
  if (a["data-magnet"]) { const [strength, radius] = nums(a["data-magnet"]); o.magnet = { strength: strength!, radius }; }
  if (a["data-friction"]) o.friction = Number(a["data-friction"]);
  if (a["data-set-layer"]) o.setLayer = Number(a["data-set-layer"]);
  if (a["data-drain"] === "true") o.drain = true;
  if (a["data-score"] || a["data-xp"]) o.onEnter = { score: num(a["data-score"]), xp: num(a["data-xp"]) };
  o.layers = layersOf(a["data-layers"]);
  if (a["data-enter-dir"]) o.enterDirDeg = Number(a["data-enter-dir"]);
  return o;
}

/** Apply every element with a data-role. Returns the ids it handled. */
export function applySvgRoles(t: TableBuilder, doc: SvgDoc): string[] {
  const done: string[] = [];
  for (const s of doc.shapes) {
    const a = s.meta.attrs ?? {};
    const role = a["data-role"];
    if (!role) continue;
    const label = s.meta.id ?? `<${s.meta.tag}>`;
    try {
      switch (role) {
        case "wall": t.walls(s, { id: a.id, restitution: num(a["data-restitution"]), layers: layersOf(a["data-layers"]) }); break;
        case "zone": t.zone(s, zoneOptions(a)); break;
        case "drain": t.drain(s); break;
        case "bumper": t.bumper(s, { kick: num(a["data-kick"]), score: num(a["data-score"]), xp: num(a["data-xp"]) }); break;
        case "post": t.post(s); break;
        case "flipper": t.flipper(s, {
          swingDeg: num(a["data-swing"]), speed: num(a["data-speed"]), radius: num(a["data-radius"]),
          button: a["data-button"] as ButtonName | undefined, player: num(a["data-player"]),
        }); break;
        case "puncher": t.puncher(s, {
          impulse: pt(a["data-impulse"]) ?? [0, -3000], cooldown: num(a["data-cooldown"]),
          button: (a["data-button"] as ButtonName | undefined) ?? "special", player: num(a["data-player"]),
        }); break;
        case "launcher": { const [x, y] = s.center(); t.launcher(x, y, num(a["data-speed"]) ?? 3600, num(a["data-jitter"]) ?? 150); break; }
        default: throw new Error(`unknown data-role "${role}"`);
      }
    } catch (e) {
      throw new Error(`svg element ${label}: ${(e as Error).message}`);
    }
    done.push(label);
  }
  return done;
}
