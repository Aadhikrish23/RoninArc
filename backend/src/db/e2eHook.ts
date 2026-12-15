import type { Express, Request, Response } from "express";
import { isCloud } from "../shared/runtimeMode";
import { db } from "./client";

/**
 * True only for the e2e suite's PC backend: E2E_SQL_HOOK=1, never in RoninArc Cloud and never in the packaged app
 * (main.js starts the backend with ELECTRON_EMBEDDED=1), whatever else is in the environment.
 */
export const e2eSqlHookEnabled = () => process.env.E2E_SQL_HOOK === "1" && !isCloud() && process.env.ELECTRON_EMBEDDED !== "1";

// BigInt (count(*)) is not JSON: send it as a number when it fits, else as text.
const toJson = (_key: string, value: unknown) =>
  typeof value === "bigint" ? (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString()) : value;

/**
 * Test-only: `POST /__e2e/sql` with `{ sql, params? }` runs one statement on the shared database and returns its rows,
 * so the e2e suite can look at (and set up) tables directly. Not mounted unless `E2E_SQL_HOOK=1` and the process is not
 * the cloud; the packaged app and the cloud never set that variable (and the packaged app is refused even if it did). Anything else about it is a 404 like any other route.
 */
export function mountE2eHook(app: Express): void {
  if (!e2eSqlHookEnabled()) return;
  app.post("/__e2e/sql", async (req: Request, res: Response) => {
    if (!e2eSqlHookEnabled()) return res.status(404).json({ Status: "fail", error: "Route not found" });
    const { sql, params } = (req.body ?? {}) as { sql?: unknown; params?: unknown };
    if (typeof sql !== "string" || sql.trim() === "" || (params !== undefined && !Array.isArray(params))) {
      return res.status(400).json({ Status: "fail", error: "Send { sql: string, params?: array }" });
    }
    try {
      const rows = await db().$queryRawUnsafe<unknown[]>(sql, ...((params as unknown[]) ?? []));
      return res.type("json").send(JSON.stringify({ rows }, toJson));
    } catch (error) {
      return res.status(400).json({ Status: "fail", error: error instanceof Error ? error.message : String(error) });
    }
  });
}
