import { useEffect, useState } from "react";
import { Button, type ButtonProps } from "@chakra-ui/react";
import { FiFolder, FiPlay, FiSearch } from "react-icons/fi";
import type { Game } from "../types/library";
import { getGamePages, resolveLaunch } from "../utils/launch";
import { GamePageButtons } from "./GamePageButton";

interface Props extends Omit<ButtonProps, "onClick"> {
  game: Game;
  isRunning?: boolean;
  onLaunch: () => void;
}

/** True once the saved location is known to point at nothing (moved or uninstalled). */
function useMissingFile(path: string) {
  const [missing, setMissing] = useState("");
  useEffect(() => {
    let gone = false;
    if (path) {
      window.electronAPI
        ?.pathExists?.(path)
        .then((exists) => !gone && setMissing(exists ? "" : path))
        .catch(() => undefined);
    }
    return () => {
      gone = true;
    };
  }, [path]);
  return Boolean(path) && missing === path;
}

/**
 * The one button for starting a game, wherever it is shown. It says what will happen:
 * Launch, Set location (none saved yet), Locate game (the file moved) or Open in the store that owns it.
 */
export default function LaunchButton({ game, isRunning = false, onLaunch, ...buttonProps }: Props) {
  const pages = getGamePages(game);
  const { path } = resolveLaunch(game);
  const missing = useMissingFile(path);
  // A store says it's installed but gave no program: launching asks which way to start it.
  const storeInstalled = Object.values(game.providers || {}).some((p) => p.installed === true);

  if (pages.length) return <GamePageButtons pages={pages} {...buttonProps} />;

  const [label, Icon] = isRunning
    ? ["Running", FiPlay]
    : missing
      ? ["Locate game", FiSearch]
      : path || storeInstalled
        ? ["Launch", FiPlay]
        : ["Set location", FiFolder];

  return (
    <Button
      colorScheme={isRunning ? "green" : "purple"}
      variant={label === "Launch" || isRunning ? "solid" : "outline"}
      leftIcon={<Icon />}
      isDisabled={isRunning}
      onClick={(e) => {
        // These sit on cards and rows that open the game's page when clicked.
        e.stopPropagation();
        onLaunch();
      }}
      {...buttonProps}
    >
      {label}
    </Button>
  );
}
