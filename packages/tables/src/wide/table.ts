/**
 * wide-01 (4000 x 2400 mm): a table larger than the screen, for the follow
 * camera. Everything comes from data-roles in table.svg.
 */
import { TableBuilder, applySvgRoles, type SvgDoc } from "@pinball/tablekit";
import type { TableDef } from "@pinball/sim";

export const id = "wide-01";

export default function build(svg: SvgDoc): TableDef {
  const t = new TableBuilder({ id, width: 4000, height: 2400, restitution: 0.55, maxBalls: 3, maxSpeed: 2500 }).useSvg(svg);
  applySvgRoles(t, svg);
  return t.build();
}
