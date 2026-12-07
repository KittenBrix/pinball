/**
 * Demo table: geometry from table.svg, behaviour from data-roles in the SVG
 * plus code below. Shows the three ways to author:
 *   1. data-role attributes in the SVG (no code)
 *   2. SVG shapes referenced by id from code
 *   3. shapes created purely in code
 */
import { TableBuilder, applySvgRoles, Shape, type SvgDoc } from "@pinball/tablekit";
import type { TableDef } from "@pinball/sim";

export const id = "demo-01";

export default function build(svg: SvgDoc): TableDef {
  const t = new TableBuilder({ id, width: 600, height: 1000, restitution: 0.55, maxBalls: 3, maxSpeed: 2500 }).useSvg(svg);

  // 1. everything tagged with data-role
  applySvgRoles(t, svg);

  // 2. SVG shapes with code behaviour
  t.walls("left-sling", { restitution: 0.9 });
  t.walls(svg.get("left-sling").mirrorX(280), { restitution: 0.9, id: "right-sling" }); // symmetric partner
  t.ramp({
    entry: "ramp-entry",
    exit: "ramp-exit",
    rails: ["ramp-rail-outer", "ramp-rail-inner"],
    layer: 1,
    uphill: { area: "ramp-surface", angleDeg: 90, strength: 700 }, // pulls back down the ramp
  });
  t.zone("ramp-fallback", { setLayer: 0, layers: [1] }); // rolled back out of the ramp
  // cap over the ramp's exit: a ball dropping off the top (layer 0) is turned down and right, not into the cabinet arc
  t.walls(Shape.line([98, 92], [150, 68]), { id: "ramp-cap", layers: [0] });
  // magnetic rail up the middle of the ramp: guides the ball between the side rails, released at both ends
  t.rail([110, 600], [110, 190], { id: "ramp-magnet", strength: 1500, radius: 40, layers: [1] });

  // one-way gate across the launch lane's top: balls can be launched up through it, but can't drop into the lane
  t.walls(Shape.line([560, 270], [600, 235]), { id: "lane-oneway", oneWay: [0, -1] });

  // 3. pure code shapes: a sand trap that eats speed
  t.zone(Shape.ellipse(450, 700, 45, 28), { id: "sand", friction: 0.7 });

  return t.build();
}
