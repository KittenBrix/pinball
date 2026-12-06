import { testTable, type TableDef } from "@pinball/sim";
import { TABLES as BAKED } from "@pinball/tables";

/** Every table a replay may reference, by id: all baked tables plus the engine's test table. */
export const TABLES: Record<string, TableDef> = {
  ...BAKED,
  [testTable.id]: testTable,
};
