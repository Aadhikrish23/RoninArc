import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS } from "../src/db/migrations.generated";

/** Standalone-only: accounts, tokens, cloud sync and its bookkeeping. Hina has its own accounts and one database. */
const NOT_IN_HINA = ["users", "workspaces", "refresh_tokens", "password_resets", "link_codes", "tombstones", "sync_links", "sync_intents", "meta", "daily_usages"];
const HINA_ONLY = ["profile", "library_import", "import_staging"];
const UUIDS = ["user_id", "workspace_id"];

async function columns(sql: string[]) {
  const lite = await PGlite.create();
  for (const statements of sql) await lite.exec(statements);
  const { rows } = await lite.query<{ table_name: string; column_name: string; udt_name: string; is_nullable: string; column_default: string | null }>(
    `SELECT table_name, column_name, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'roninarc' ORDER BY 1, 2`,
  );
  await lite.close();
  return rows;
}

test("the Hina tables have the standalone columns; a new one has to be added to hina/migrations too", async () => {
  const dir = path.resolve(__dirname, "..", "hina", "migrations");
  const hina = await columns([
    "CREATE SCHEMA roninarc; SET search_path = roninarc;",
    ...readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(path.join(dir, f), "utf8")),
  ]);
  const standalone = await columns(MIGRATIONS.map((m) => m.sql));
  const shape = (rows: typeof hina, skip: string[]) =>
    rows
      .filter((r) => !skip.includes(r.table_name))
      .map((r) => `${r.table_name}.${r.column_name} ${UUIDS.includes(r.column_name) ? "id" : r.udt_name} ${r.is_nullable} ${(r.column_default ?? "").replace(/::[a-z_ ]+(\[\])?/g, "")}`);
  assert.deepEqual(shape(hina, HINA_ONLY), shape(standalone, NOT_IN_HINA));
  assert.ok(hina.filter((r) => UUIDS.includes(r.column_name)).every((r) => r.udt_name === "uuid"));
});
