import type { Note } from "../../generated/prisma/client";
import { db } from "../../db/client";
import { isId, isUserId, newId } from "../../db/ids";
import { touch } from "../../db/touch";
import { workspaceIdFor } from "../../db/workspace";

/** One row of the notes table, as Prisma returns it. */
export type NoteRow = Note;

/**
 * The JSON the API has always sent for a note: `_id` (no `id`: the Mongoose model had no virtuals), the owner and the
 * game, the text and ISO dates. None of the storage-only columns (workspace, sync bookkeeping).
 */
export function noteJson(row: NoteRow) {
  return {
    _id: row.id,
    userId: row.userId,
    gameId: row.gameId,
    content: row.content,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A game's notes, newest first (ties: the later id first). */
export function gameNoteRows(userId: string, gameId: string): Promise<NoteRow[]> {
  if (!isUserId(userId) || !isId(gameId)) return Promise.resolve([]);
  return db().note.findMany({ where: { userId, gameId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
}

/** Writes a new note (no activity entry: `noteService.createNote` adds that). `content` is stored as given. */
export async function insertNote(userId: string, gameId: string, content: string): Promise<NoteRow> {
  return db().note.create({ data: touch({ id: newId(), userId, workspaceId: await workspaceIdFor(userId), gameId, content }) });
}
