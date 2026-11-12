import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const MIGRATIONS = join(import.meta.dirname, "../../../../db/migrations");

/** The `-- migrate:up` sections of every dbmate migration, in order. */
export function migrationsUp(): string {
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => readFileSync(join(MIGRATIONS, f), "utf8").split("-- migrate:down")[0]!.replace("-- migrate:up", ""))
    .join("\n");
}

/** Creates a fresh schema with the full migration applied. Returns its name and a drop function. */
export async function freshSchema(connectionString: string) {
  const schema = `t_${randomBytes(6).toString("hex")}`;
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`create schema ${schema}; set search_path = ${schema}, public;`);
    await client.query(migrationsUp());
  } finally {
    await client.end();
  }
  return {
    schema,
    async drop() {
      const c = new pg.Client({ connectionString });
      await c.connect();
      await c.query(`drop schema ${schema} cascade`).finally(() => c.end());
    },
  };
}
