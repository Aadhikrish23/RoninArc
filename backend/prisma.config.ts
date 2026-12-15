import { defineConfig } from "prisma/config";

// Only used by the Prisma CLI (generate, migrate diff). The app connects through its own adapter (src/db/client.ts),
// so the URL here is a placeholder that is never contacted.
export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: { url: process.env.DATABASE_URL ?? "postgresql://x:x@localhost:5432/x" },
});
