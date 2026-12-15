import { defineConfig } from "prisma/config";
export default defineConfig({ schema: "schema.prisma", datasource: { url: "postgresql://x:x@localhost:5432/x" } });
