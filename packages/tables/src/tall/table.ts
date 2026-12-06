/**
 * Tall test table (800 x 2600 mm) for the follow camera: everything comes
 * from data-roles in table.svg, no extra code.
 */
import { TableBuilder, applySvgRoles, type SvgDoc } from "@pinball/tablekit";
import type { TableDef } from "@pinball/sim";

export const id = "tall-01";

export default function build(svg: SvgDoc): TableDef {
  const t = new TableBuilder({ id, width: 800, height: 2600, restitution: 0.55, maxBalls: 3, maxSpeed: 2500 }).useSvg(svg);
  applySvgRoles(t, svg);
  return t.build();
}
