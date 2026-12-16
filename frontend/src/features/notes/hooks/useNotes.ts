import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@chakra-ui/react";

import noteApi from "../api/noteApi";
import eventBus from "../../../shared/events/EventBus";
import type { Note } from "../types/note";

export function useNotes(gameId: string | undefined) {
  const toast = useToast();

  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // The game whose notes are on screen: a reload of those (the assistant changed them, a sync brought changes) happens in place,
  // without the placeholder and without touching a note being edited.
  const shownFor = useRef<string | undefined>(undefined);

  const fetchNotes = useCallback(async (quiet = false) => {
    if (!gameId) {
      shownFor.current = undefined;
      setNotes([]);
      return;
    }

    const inPlace = quiet && shownFor.current === gameId;
    try {
      if (!inPlace) setLoading(true);
      const data = await noteApi.getNotes(gameId);
      shownFor.current = gameId;
      setNotes(data);
    } catch {
      if (!inPlace) setNotes([]);
    } finally {
      if (!inPlace) setLoading(false);
    }
  }, [gameId]);

  useEffect(() => {
    fetchNotes();
  }, [fetchNotes]);

  // Notes the assistant added or changed, or that came from another device.
  useEffect(() => eventBus.subscribe("notes.updated", () => void fetchNotes(true)), [fetchNotes]);

  const addNote = async (content: string) => {
    if (!gameId || !content.trim()) return;

    try {
      setSaving(true);
      const created = await noteApi.createNote(gameId, content);
      setNotes((prev) => [created, ...prev]);
    } catch {
      toast({
        title: "Failed to add note",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
    } finally {
      setSaving(false);
    }
  };

  const removeNote = async (noteId: string) => {
    const previous = notes;
    setNotes((prev) => prev.filter((n) => n._id !== noteId));

    try {
      await noteApi.deleteNote(noteId);
    } catch {
      setNotes(previous);
      toast({
        title: "Failed to delete note",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
    }
  };

  const editNote = async (noteId: string, content: string) => {
    if (!content.trim()) return false;
    try {
      const updated = await noteApi.updateNote(noteId, content);
      setNotes((prev) => prev.map((n) => (n._id === noteId ? updated : n)));
      return true;
    } catch {
      toast({
        title: "Failed to save note",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
      return false;
    }
  };

  return { notes, loading, saving, addNote, editNote, removeNote };
}
