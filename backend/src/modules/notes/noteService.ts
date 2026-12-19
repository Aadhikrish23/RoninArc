import { db } from "../../db/client";
import { isId, isUserId } from "../../db/ids";
import { touch } from "../../db/touch";
import activityService from "../activity/activityService";
import { gameTitleOf } from "../library/gameStore";
import { gameNoteRows, insertNote, noteJson } from "./noteStore";

const MAX_NOTE_LENGTH = 2000;

/** "Added a note to Hades" reads better in the activity feed than "Added a note". */
const titleOf = (userId: string, gameId: unknown) => gameTitleOf(userId, String(gameId));

const noteLabel = async (prefix: string, userId: string, gameId: unknown, fallback: string) => {
  const title = await titleOf(userId, gameId);
  return title ? `${prefix} ${title}` : fallback;
};

/** The text of a note, trimmed; throws what the notes model always refused: nothing, or more than 2000 characters. */
const cleanContent = (content: string) => {
  const text = String(content ?? "").trim();
  if (!text) throw new Error("Note content is required");
  if (text.length > MAX_NOTE_LENGTH) throw new Error(`Note must be ${MAX_NOTE_LENGTH} characters or fewer`);
  return text;
};

const getNotesForGame = async (userId: string, gameId: string) => {
  return (await gameNoteRows(userId, gameId)).map(noteJson);
};

const createNote = async (userId: string, gameId: string, content: string) => {
  if (!isId(gameId)) throw new Error("Invalid game id");
  const note = await insertNote(userId, gameId, cleanContent(content));

  await activityService.createActivity(
    userId,
    "NOTE_CREATED",
    await noteLabel("Added a note to", userId, gameId, "Added a note"),
    gameId,
  );

  return noteJson(note);
};

const updateNote = async (userId: string, noteId: string, content: string) => {
  const text = cleanContent(content);
  if (!isId(noteId) || !isUserId(userId)) return null;
  const { count } = await db().note.updateMany({ where: { id: noteId, userId }, data: touch({ content: text }) });
  if (count === 0) return null;
  const note = await db().note.findFirst({ where: { id: noteId, userId } });
  return note ? noteJson(note) : null;
};

const deleteNote = async (userId: string, noteId: string) => {
  if (!isId(noteId) || !isUserId(userId)) return null;
  const found = await db().note.findFirst({ where: { id: noteId, userId } });
  if (!found) return null;
  // The sync tombstone is written in the same transaction as the delete. Someone else may have deleted it first.
  const { count } = await db().note.deleteMany({ where: { id: noteId, userId } });
  if (count === 0) return null;

  await activityService.createActivity(
    userId,
    "NOTE_DELETED",
    await noteLabel("Deleted a note on", userId, found.gameId, "Deleted a note"),
    found.gameId,
  );

  return noteJson(found);
};

export default {
  getNotesForGame,
  createNote,
  updateNote,
  deleteNote,
};
