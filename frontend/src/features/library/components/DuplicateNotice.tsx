import { useState } from "react";
import { Alert, AlertDescription, AlertIcon, Button, useToast } from "@chakra-ui/react";
import libraryApi from "../api/libraryApi";
import { useLibrary } from "../hooks/useLibrary";
import type { Game } from "../types/library";
import { eventBus } from "../../../shared/events/EventBus";
import { getErrorMessage } from "../../../shared/utils/error";

const plain = (title: string) => title.toLowerCase().replace(/[™®©]/g, "").replace(/[^\p{L}\p{N}]+/gu, "");

/** Shown on a game that is in the library twice, with one step to make it one. */
export default function DuplicateNotice({ game }: { game: Game }) {
  const { games } = useLibrary();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Two games that IGDB knows as different entries (God of War 2005 and 2018) are never the same game.
  const differentGames = (a: Game, b: Game) => Boolean(a.igdbId && b.igdbId && a.igdbId !== b.igdbId);
  const other = games.find((g) => g._id !== game._id && plain(g.title) === plain(game.title) && !differentGames(g, game));
  if (!other) return null;

  const merge = async () => {
    setBusy(true);
    try {
      await libraryApi.mergeGame(game._id, other._id);
      eventBus.publish("library.updated");
      eventBus.publish("collection.updated");
      eventBus.publish("review.updated");
      eventBus.publish("notes.updated");
      eventBus.publish("dashboard.updated");
      toast({ title: `Merged into one ${game.title}`, status: "success" });
    } catch (error) {
      toast({ title: "Couldn't merge them", description: getErrorMessage(error), status: "error" });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <Alert status="warning" borderRadius="lg" mb={4} flexWrap="wrap" gap={2}>
      <AlertIcon mr={0} />
      <AlertDescription flex="1" minW="180px" fontSize="sm">
        {confirming
          ? "The two become this one entry, keeping store links, notes and play time."
          : "You have this game twice."}
      </AlertDescription>
      {confirming ? (
        <>
          <Button size="sm" colorScheme="purple" isLoading={busy} onClick={() => void merge()}>Merge</Button>
          <Button size="sm" variant="ghost" isDisabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>Merge the two</Button>
      )}
    </Alert>
  );
}
