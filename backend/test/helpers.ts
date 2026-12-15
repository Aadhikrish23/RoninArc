import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { PrismaClient } from "../src/generated/prisma/client";

/** A fresh in-memory PGlite database with a plain (unextended, unmigrated) Prisma client on it. */
export async function memoryClient() {
  const pg = await PGlite.create();
  const client = new PrismaClient({ adapter: new PrismaPGlite(pg) });
  return {
    pg,
    client,
    async close() {
      await client.$disconnect();
      if (!pg.closed) await pg.close();
    },
  };
}

export const ID = (n: number) => n.toString(16).padStart(24, "0");
