import type { SqlDatabase } from "./database.js";
function quote(name: string) {
  return "`" + name.replaceAll("`", "``") + "`";
}
/** Re-enabling FOREIGN_KEY_CHECKS does not validate existing rows. */
export async function verifyMysqlForeignKeys(db: SqlDatabase): Promise<void> {
  const keys = await db
    .prepare(
      "SELECT TABLE_NAME AS childTable,COLUMN_NAME AS childColumn,REFERENCED_TABLE_NAME AS parentTable,REFERENCED_COLUMN_NAME AS parentColumn,CONSTRAINT_NAME AS constraintName,ORDINAL_POSITION AS position FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION",
    )
    .all<{
      childTable: string;
      childColumn: string;
      parentTable: string;
      parentColumn: string;
      constraintName: string;
      position: number;
    }>();
  const groups = new Map<string, typeof keys>();
  for (const key of keys) {
    const name = `${key.childTable}:${key.constraintName}`;
    groups.set(name, [...(groups.get(name) ?? []), key]);
  }
  for (const group of groups.values()) {
    const first = group[0];
    const matches = group
      .map((key) => `p.${quote(key.parentColumn)}=c.${quote(key.childColumn)}`)
      .join(" AND ");
    const populated = group
      .map((key) => `c.${quote(key.childColumn)} IS NOT NULL`)
      .join(" AND ");
    const invalid = await db
      .prepare(
        `SELECT 1 AS invalid FROM ${quote(first.childTable)} c LEFT JOIN ${quote(first.parentTable)} p ON ${matches} WHERE ${populated} AND p.${quote(first.parentColumn)} IS NULL LIMIT 1`,
      )
      .get();
    if (invalid)
      throw new Error(
        `Imported relation failed validation: ${first.childTable}.${first.constraintName}`,
      );
  }
}
