/* eslint-disable react-refresh/only-export-components, @typescript-eslint/no-explicit-any */
import { createContext, useState, useEffect, useCallback, useRef } from "react";
import type { ReactNode } from "react";
import { useToast } from "@chakra-ui/react";
import { useAuth } from "../../auth/context/AuthContext";
import libraryApi from "../api/libraryApi";
import type { Game, Status, AddGamePayload, UpdateGamePayload } from "../types/library";
import ClearedToast from "../components/ClearedToast";
import DuplicateDialog from "../components/DuplicateDialog";
import { eventBus } from "../../../shared/events/EventBus";

export interface LibraryContextType {
  games: Game[];
  loading: boolean;
  error: string | null;
  initialized: boolean;
  fetchLibrary: (force?: boolean) => Promise<void>;
  addGame: (payload: AddGamePayload) => Promise<Game>;
  updateGame: (id: string, payload: UpdateGamePayload) => Promise<Game>;
  updateStatus: (id: string, status: Status, opts?: { silent?: boolean }) => Promise<Game>;
  deleteGame: (id: string) => Promise<void>;
  refreshGame: (id: string) => Promise<void>;
  replaceGame: (updatedGame: Game) => void;
}

export const LibraryContext = createContext<LibraryContextType | undefined>(undefined);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [games, setGames] = useState<Game[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState<boolean>(false);

  const toast = useToast();
  const { isAuthenticated } = useAuth();

// Only the first load shows the full-page spinner; later refreshes (after an
// add, a status change or an AI action) update in place.
const hasLoadedRef = useRef(false);
const fetchLibrary = useCallback(async () => {
  try {
    if (!hasLoadedRef.current) setLoading(true);
    setError(null);

    const games = await libraryApi.getUserLibrary();

    setGames(games);
    setInitialized(true);
    hasLoadedRef.current = true;
  } catch (err: any) {
    // A reload that fails while the games are on screen (the window reloads quietly when a sync brings changes) keeps them there.
    if (!hasLoadedRef.current) setError(err.message || "Failed to load library");
  } finally {
    setLoading(false);
  }
}, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    const unsubscribe = eventBus.subscribe("library.updated", () => {
      fetchLibrary();
    });
    return unsubscribe;
  }, [isAuthenticated, fetchLibrary]);

  // Clean state on logout
  useEffect(() => {
    if (!isAuthenticated) {
      hasLoadedRef.current = false;
      setGames([]);
      setInitialized(false);
      setLoading(false);
      setError(null);
    }
  }, [isAuthenticated]);

  const replaceGame = useCallback((updated: Game) => {
    setGames((prev) => prev.map((g) => (g._id === updated._id ? updated : g)));
  }, []);

  // The server refused a title you already have: ask before making a second entry.
  const [duplicate, setDuplicate] = useState<{ message: string; answer: (addAnyway: boolean) => void } | null>(null);

  const addGame = async (payload: AddGamePayload): Promise<Game> => {
    let created: Game;
    try {
      created = await libraryApi.addGame(payload);
    } catch (err: any) {
      const message: string = err?.response?.data?.error ?? "";
      if (err?.response?.status !== 409 || !message.startsWith("You already have")) throw err;
      const addAnyway = await new Promise<boolean>((answer) => setDuplicate({ message, answer }));
      setDuplicate(null);
      const title = payload.title.trim().toLowerCase();
      const existing = games.find((g) => g.title.trim().toLowerCase() === title) ?? games[0];
      if (!addAnyway) return existing;
      created = await libraryApi.addGame({ ...payload, allowDuplicate: true });
    }
    setGames((prev) => [...prev, created]);
    toast({
      title: `Added ${created.title} to your library`,
      status: "success",
      duration: 2500,
      isClosable: true,
    });
    return created;
  };

  const updateGame = async (id: string, payload: UpdateGamePayload): Promise<Game> => {
    const updated = await libraryApi.updateGame(id, payload);
    replaceGame(updated);
    return updated;
  };

const updateStatus = async (
  id: string,
  status: Status,
  opts?: { silent?: boolean },
): Promise<Game> => {
  const updated = await libraryApi.updateGame(id, {
    progressStatus: status,
  });

  replaceGame(updated);

  if (!opts?.silent) {
    if (status === "completed") {
      toast({
        id: "status-change",
        duration: 4500,
        isClosable: true,
        render: ({ onClose }) => <ClearedToast title={updated.title} onClose={onClose} />,
      });
    } else {
      const label: Record<string, string> = { none: "No status", plan: "Plan to Play", playing: "Playing", paused: "Paused", dropped: "Dropped" };
      const toastOpts = { title: `${updated.title} moved to ${label[status] ?? status}`, status: "success" as const, duration: 2200, isClosable: true };
      if (toast.isActive("status-change")) toast.update("status-change", toastOpts);
      else toast({ id: "status-change", ...toastOpts });
    }
  }

  return updated;
};

  const deleteGame = async (id: string): Promise<void> => {
    await libraryApi.deleteGame(id);
    setGames((prev) => prev.filter((g) => g._id !== id));
  };

  const refreshGame = async (id: string): Promise<void> => {
    try {
      const updated = await libraryApi.getGameById(id);
      replaceGame(updated);
    } catch (err: any) {
      console.error(`Failed to refresh game ${id}:`, err);
    }
  };

  return (
    <LibraryContext.Provider
      value={{
        games,
        loading,
        error,
        initialized,
        fetchLibrary,
        addGame,
        updateGame,
        updateStatus,
        deleteGame,
        refreshGame,
        replaceGame,
      }}
    >
      {children}
      {duplicate && <DuplicateDialog message={duplicate.message} onAnswer={duplicate.answer} />}
    </LibraryContext.Provider>
  );
}
export default LibraryContext;
