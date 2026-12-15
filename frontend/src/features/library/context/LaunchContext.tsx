/* eslint-disable react-refresh/only-export-components */
import { useToast } from "@chakra-ui/react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import libraryApi from "../api/libraryApi";
import activityApi from "../../activity/api/activityApi";
import { usePlaySession } from "../../playSession/hooks/usePlaySession";
import { resolveLaunch } from "../utils/launch";
import { canLaunchGames } from "../../../shared/utils/runtime";
import { eventBus } from "../../../shared/events/EventBus";
import LaunchModal from "../components/LaunchModal";

import type { Game } from "../types/library";

/** Published by the AI assistant when the backend hands back a `launch_game` client action. */
export const AI_LAUNCH_EVENT = "ai.launchGame";

/** Shown in the dialog when a saved launch path no longer starts the game. */
const PATH_CHANGED =
  "RoninArc couldn't start this game from the saved location. The path may have changed. Check it and update it.";

/** The desktop app reported that the game didn't start. */
class LaunchFailed extends Error {}
class LaunchRefused extends Error {}
class LaunchCancelled extends Error {}

const NOT_A_GAME = "RoninArc won't run that program as a game. Pick the game's own .exe file.";

interface LaunchContextValue {
  /**
   * The Launch button: starts the game straight away when its saved path works. The dialog only
   * appears when there is no path yet, or the saved one no longer starts the game.
   * Resolves true when the game is running.
   */
  launchGame: (game: Game) => Promise<boolean>;
  /** Opens the launch dialog to change a game's path (no-op outside the desktop app). */
  openLaunchModal: (game: Game, notice?: string) => void;
  /** Launches a library game by id (the assistant): same rules as the Launch button. */
  launchById: (gameId: string) => Promise<void>;
  runningGames: Set<string>;
}

const LaunchContext = createContext<LaunchContextValue | undefined>(undefined);

/**
 * One launcher for the whole signed-in app. Running state and the game-exit
 * listener used to live in each page, so a game that exited while you were on
 * a page without launch buttons never had its play session ended, and the AI
 * assistant had no way to launch anything at all.
 */
export function LaunchProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const { startSession, endSession } = usePlaySession();

  const [game, setGame] = useState<Game | null>(null);
  const [launchPath, setLaunchPath] = useState("");
  const [notice, setNotice] = useState("");
  const [runningGames, setRunningGames] = useState<Set<string>>(new Set());
  const runningRef = useRef(runningGames);
  runningRef.current = runningGames;

  const setRunning = (gameId: string, running: boolean) =>
    setRunningGames((prev) => {
      const next = new Set(prev);
      if (running) next.add(gameId);
      else next.delete(gameId);
      return next;
    });

  useEffect(() => {
    if (!window.electronAPI?.onGameExited) return;

    const unsubscribe = window.electronAPI.onGameExited(async (gameId, endedAt) => {
      try {
        await endSession(gameId, endedAt);
        setRunning(gameId, false);
        toast({ title: "Play session ended", status: "success" });
        eventBus.publish("dashboard.updated");
      } catch (err) {
        console.error(err);
      }
    });

    return () => unsubscribe();
  }, [endSession, toast]);

  const closeLaunchModal = () => {
    setGame(null);
    setLaunchPath("");
    setNotice("");
  };

  const openLaunchModal = useCallback((selectedGame: Game, message = "") => {
    if (!canLaunchGames()) return;
    setGame(selectedGame);
    setLaunchPath(resolveLaunch(selectedGame).path);
    setNotice(message);
  }, []);

  /** Starts the session, asks Electron to run the executable, and undoes the session if that fails. */
  const startLaunch = useCallback(
    async (target: Game, path: string) => {
      await startSession(target._id);
      setRunning(target._id, true);
      try {
        // false = the app couldn't start it (file gone, blocked): no "Launching" toast, no play session.
        // "refused" = not a program RoninArc will run; "cancelled" = you said no when asked.
        const started: unknown = await window.electronAPI?.launchGame(target._id, path);
        if (started === false) throw new LaunchFailed();
        if (started === "refused") throw new LaunchRefused();
        if (started === "cancelled") throw new LaunchCancelled();
      } catch (err) {
        await endSession(target._id).catch(() => {});
        setRunning(target._id, false);
        throw err;
      }
      await activityApi.recordLaunch(target._id);
      toast({ title: `Launching ${target.title}`, status: "success" });
      eventBus.publish("dashboard.updated");
    },
    [startSession, endSession, toast],
  );

  const launchGame = useCallback(
    async (shown: Game) => {
      if (!canLaunchGames()) return false;
      // The page's copy of the game can be stale (a path saved in the dialog isn't in it): ask the server.
      const target = await libraryApi.getGameById(shown._id).catch(() => shown);
      if (runningRef.current.has(target._id)) {
        toast({ title: "That game is already running", status: "info" });
        return true;
      }
      const resolved = resolveLaunch(target);
      // First time: nothing saved yet, so ask once. The chosen path is saved for good.
      if (!resolved.path) {
        openLaunchModal(target);
        return false;
      }
      // A saved path whose file is gone (moved, uninstalled): say so instead of failing silently.
      const exists = window.electronAPI?.pathExists ? await window.electronAPI.pathExists(resolved.path).catch(() => true) : true;
      if (!exists) {
        openLaunchModal(target, PATH_CHANGED);
        return false;
      }
      try {
        await startLaunch(target, resolved.path);
        return true;
      } catch (err) {
        if (err instanceof LaunchCancelled) return false;
        if (err instanceof LaunchRefused) {
          openLaunchModal(target, NOT_A_GAME);
        } else if (err instanceof LaunchFailed) {
          openLaunchModal(target, PATH_CHANGED);
        } else {
          console.error(err);
          toast({ title: "Failed to launch game", status: "error" });
        }
        return false;
      }
    },
    [openLaunchModal, startLaunch, toast],
  );

  const launchById = useCallback(
    async (gameId: string) => {
      if (!canLaunchGames()) return;
      try {
        await launchGame({ _id: gameId } as Game);
      } catch (err) {
        console.error(err);
        toast({ title: "Failed to launch game", status: "error" });
      }
    },
    [launchGame, toast],
  );

  useEffect(
    () =>
      eventBus.subscribe(AI_LAUNCH_EVENT, (data) => {
        const gameId = (data as { gameId?: string } | undefined)?.gameId;
        if (gameId) void launchById(gameId);
      }),
    [launchById],
  );

  const handlePickExePath = async () => {
    if (!game) return;
    const selected = await window.electronAPI?.selectExePath();
    if (!selected) return;
    await saveLaunchPath(selected);
  };

  const [choices, setChoices] = useState<string[]>([]);

  const saveLaunchPath = async (selected: string) => {
    if (!game) return;
    setChoices([]);
    await libraryApi.updateGame(game._id, { exePath: selected });
    eventBus.publish("library.updated"); // the buttons behind this dialog say "Set location" until they reload
    setLaunchPath(selected);
    setNotice("");
    setGame({ ...game, exePath: selected });
    toast({ title: "Launch path updated", status: "success" });
  };

  const handlePickFolder = async () => {
    if (!game) return;
    const found = await window.electronAPI?.selectGameFolder?.(game.title);
    if (!found) return;
    if (found.best) await saveLaunchPath(found.best);
    else if (found.others.length) setChoices(found.others);
    else toast({ title: "No game program found in that folder", description: "Pick the .exe file yourself.", status: "warning" });
  };

  const handleLaunchGame = async () => {
    if (!game) return;
    if (!launchPath) {
      toast({ title: "No executable selected", status: "warning" });
      return;
    }
    try {
      await startLaunch(game, launchPath);
      closeLaunchModal();
    } catch (err) {
      if (err instanceof LaunchCancelled) return;
      if (err instanceof LaunchRefused) {
        setNotice(NOT_A_GAME);
        return;
      }
      if (err instanceof LaunchFailed) {
        setNotice(PATH_CHANGED);
        return;
      }
      console.error(err);
      toast({ title: "Failed to launch game", status: "error" });
    }
  };

  const handleLaunchLauncher = (uri: string) => {
    window.open(uri);
    closeLaunchModal();
  };

  return (
    <LaunchContext.Provider value={{ launchGame, openLaunchModal, launchById, runningGames }}>
      {children}
      <LaunchModal
        game={game}
        launchPath={launchPath}
        notice={notice}
        onClose={closeLaunchModal}
        onEditPath={handlePickExePath}
        onPickFolder={window.electronAPI?.selectGameFolder ? handlePickFolder : undefined}
        choices={choices}
        onChoose={(path) => void saveLaunchPath(path)}
        onLaunch={handleLaunchGame}
        onLaunchLauncher={handleLaunchLauncher}
      />
    </LaunchContext.Provider>
  );
}

export function useLaunchGame(): LaunchContextValue {
  const ctx = useContext(LaunchContext);
  if (!ctx) throw new Error("useLaunchGame must be used inside LaunchProvider");
  return ctx;
}
