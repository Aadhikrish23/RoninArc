/** Fields that are stored but never sent to API clients. */
type Hidden = "workspaceId" | "syncedUpdatedAt";

export type ApiRow<T extends { id: string }> = Omit<T, "id" | Hidden> & { _id: string; id: string };

/** Turns a Prisma row into the JSON the API has always sent: `_id` and `id`, without the storage-only fields. */
export function toApi<T extends { id: string }>(row: T): ApiRow<T> {
  const { workspaceId: _workspaceId, syncedUpdatedAt: _syncedUpdatedAt, ...rest } = row as T & Record<string, unknown>;
  return { ...rest, _id: row.id, id: row.id } as unknown as ApiRow<T>;
}

/** `toApi` plus the `imageURL` games have always carried: the artwork source the user picked. */
export function gameToApi<T extends { id: string; artwork?: unknown }>(row: T): ApiRow<T> & { imageURL: string } {
  const artwork = row.artwork as { selectedSource?: string; sources?: Record<string, string> } | null | undefined;
  const imageURL = artwork?.sources?.[artwork?.selectedSource as string] || "";
  return { ...toApi(row), imageURL };
}
