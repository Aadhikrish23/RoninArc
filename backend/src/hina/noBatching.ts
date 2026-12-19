import { Prisma, type PrismaClient } from "../generated/prisma/client";

/** `{ userId_gameId: { userId, gameId } }`, the form only `findUnique` takes, as plain conditions. */
const flatten = (where: Record<string, unknown>) =>
  Object.entries(where).reduce<Record<string, unknown>>(
    (out, [key, value]) => (key.includes("_") && value && typeof value === "object" ? { ...out, ...(value as object) } : { ...out, [key]: value }),
    {},
  );

/**
 * Prisma merges the `findUnique` calls of one tick into a single query, which runs for whichever caller came first:
 * under row-level security that hands one workspace's row to another and hides a row from its owner. `findFirst` asks
 * the same question and is never merged.
 */
export const withoutBatching = (client: PrismaClient): PrismaClient =>
  client.$extends({
    model: {
      $allModels: {
        findUnique(this: unknown, args: any): any {
          return (Prisma.getExtensionContext(this) as any).findFirst({ ...args, where: flatten(args.where) });
        },
        findUniqueOrThrow(this: unknown, args: any): any {
          return (Prisma.getExtensionContext(this) as any).findFirstOrThrow({ ...args, where: flatten(args.where) });
        },
      },
    },
  }) as unknown as PrismaClient;
