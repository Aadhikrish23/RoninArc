import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { PrismaClient } from "./generated/client.ts";
import fs from "node:fs";
/** A second, separate database: "the cloud". (The PC's is db.ts.) */
export const pglite = await PGlite.create();
await pglite.exec(fs.readFileSync(new URL("./init.sql", import.meta.url), "utf8"));
export const prisma = new PrismaClient({ adapter: new PrismaPGlite(pglite) });
