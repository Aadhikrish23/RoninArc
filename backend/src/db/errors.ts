/** Whether Prisma refused a write because a unique index already has the value. */
export const isUniqueViolation = (error: unknown): boolean => (error as { code?: string } | null)?.code === "P2002";
