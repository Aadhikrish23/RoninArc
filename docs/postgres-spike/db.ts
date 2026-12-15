import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { PrismaClient } from "./generated/client.ts";
import fs from "node:fs";

export const pglite = await PGlite.create();
await pglite.exec(fs.readFileSync(new URL("./init.sql", import.meta.url), "utf8"));
export const prisma = new PrismaClient({ adapter: new PrismaPGlite(pglite) });

/** Rows come back with `id`; the shared logic was written for `_id`. */
export const withId = <T extends { id: string }>(row: T) => ({ ...row, _id: row.id });
