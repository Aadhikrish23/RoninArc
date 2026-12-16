import { useEffect, useRef, useState } from "react";
import { useRemoteChange } from "../../../shared/sync/useRemoteChange";
import libraryApi from "../api/libraryApi";
import type { GameDbDetails, Game } from "../types/library";

const localGameToDetails = (game: Game): GameDbDetails => ({
  id: game.igdbId || 0,
  name: game.title,
  description: game.description || "No description available.",
  imageURL: game.imageURL || "",
  imageAlt: game.title,
  screenshots: game.screenshots || [],
  rating: game.communityRating || game.rating || 0,
  ratingsCount: 0,
  released: game.metadataSyncedAt
    ? new Date(game.metadataSyncedAt).toLocaleDateString()
    : "",
  website: game.website || "",
  criticScore: game.criticScore || null,
  playtime: game.playtime || 0,
  genres: game.tags || [],
  platforms: game.provider === "epic" ? ["PC"] : [],
  developers: game.developers || (game.developer ? [game.developer] : []),
  publishers: game.publishers || [],
  tags: game.tags || [],
});

export function useGameDetails(id?: string, localGame?: Game | null) {
  const [game, setGame] = useState<GameDbDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The id whose details are on screen (and whether the game has a game-database id, which the details come from).
  const shown = useRef<{ id: string; fromDatabase: boolean } | null>(null);

  // A sync brought changes in: the library game behind this page may have been edited or deleted on another device. Looked at again
  // without the loading state. The database details (IGDB) don't depend on this account's data and are not asked for again.
  useRemoteChange(() => {
    const current = shown.current;
    if (!id || !current || current.id !== id || !/^[0-9a-fA-F]{24}$/.test(id)) return;
    libraryApi
      .getGameById(id)
      .then((libraryGame) => {
        if (shown.current?.id !== id) return;
        if (!current.fromDatabase) setGame(localGameToDetails(libraryGame));
      })
      .catch((err) => {
        // Deleted on another device: the page's own "Game not found".
        if (err?.response?.status === 404 && shown.current?.id === id) {
          shown.current = null;
          setGame(null);
          setError("Game not found");
        }
      });
  });

  useEffect(() => {
    if (!id) return;

    const load = async () => {
      try {
        setLoading(true);
        setError(null);

        const isMongoId = /^[0-9a-fA-F]{24}$/.test(id);

        if (isMongoId) {
          // Always ask backend for the latest game.
          const libraryGame = await libraryApi.getGameById(id);

          if (libraryGame.igdbId) {
            const result = await libraryApi.getGameDbDetails(
              libraryGame.igdbId,
            );

            setGame(result);
            shown.current = { id, fromDatabase: true };
          } else {
            setGame(localGameToDetails(libraryGame));
            shown.current = { id, fromDatabase: false };
          }

          return;
        } else {
          // A game database id
          const data = await libraryApi.getGameDbDetails(id);
          setGame(data);
          shown.current = { id, fromDatabase: true };
        }
      } catch (err) {
        if (localGame) {
          setGame(localGameToDetails(localGame));
          shown.current = { id, fromDatabase: false };
        } else {
          setError("Failed to load game details");
        }
      } finally {
        setLoading(false);
      }
    };

    load();
  }, [id]);

  return {
    game,
    loading,
    error,
  };
}
