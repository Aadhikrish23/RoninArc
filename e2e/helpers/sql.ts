import path from "node:path";
import { API_URL, CLOUD_DATABASE_URL } from "../env";

// The backend's own driver, so the tests add no package (same approach as helpers/db.ts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Client } = require(path.resolve(__dirname, "../../backend/node_modules/pg"));

/**
 * Runs one SQL statement on the PC backend's database (PGlite) through its test-only route, POST /__e2e/sql
 * (backend/src/db/e2eHook.ts: only mounted when the suite starts the backend with E2E_SQL_HOOK=1). Returns the rows.
 */
export async function pcSql(sql: string, params: unknown[] = []): Promise<any[]> {
  const res = await fetch(`${API_URL}/__e2e/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`pcSql failed (${res.status}): ${body?.error ?? "no message"}`);
  return body.rows;
}

/** Runs one SQL statement on RoninArc Cloud's database (the suite's PostgreSQL server) over a direct connection. */
export async function cloudSql(sql: string, params: unknown[] = []): Promise<any[]> {
  const client = new Client({ connectionString: CLOUD_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end();
  }
}
