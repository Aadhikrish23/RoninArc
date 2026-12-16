import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Button, HStack, Text, useToast } from "@chakra-ui/react";

import recommendationApi from "../api/recommendationApi";
import type { Recommendation, RecommendationResult } from "../types/recommendation";
import { useLibrary } from "../../library/hooks/useLibrary";
import { getErrorMessage } from "../../../shared/utils/error";
import { useRemoteChange } from "../../../shared/sync/useRemoteChange";

const REMOTE_RELOAD_GAP_MS = 5 * 60_000;

export function useRecommendations(options: { limit: number }) {
  const toast = useToast();
  const { addGame, updateStatus } = useLibrary();
  const [data, setData] = useState<RecommendationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const lastLoadedAt = useRef(0);
  // Dismissed here: a reload that was already on its way mustn't bring them back.
  const hidden = useRef(new Set<number>());

  // `quiet`: the suggestions load again where they are (a sync brought changes): no loading state, and a failure keeps what is shown.
  const refresh = useCallback(async (quiet = false) => {
    const requestId = ++requestRef.current;
    if (!quiet) {
      setLoading(true);
      setError(null);
    }
    try {
      const result = await recommendationApi.getRecommendations({ limit: options.limit });
      // Ignore responses that arrive after a newer request.
      if (requestId !== requestRef.current) return;
      lastLoadedAt.current = Date.now();
      setData({ ...result, discover: result.discover.filter((r) => !r.igdbId || !hidden.current.has(r.igdbId)) });
    } catch (err) {
      if (requestId === requestRef.current && !quiet) setError(getErrorMessage(err));
    } finally {
      // Whoever answers last clears it: a quiet reload that replaced a loading one must not leave the skeleton up.
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [options.limit]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // The suggestions reach the game database through the key proxy: a change from another device reloads them at most once in a while
  // (a first sync of a big library announces many times), not on every change.
  useRemoteChange(() => {
    if (Date.now() - lastLoadedAt.current < REMOTE_RELOAD_GAP_MS) return;
    void refresh(true);
  });

  const removeLocally = (rec: Recommendation) =>
    setData((prev) =>
      prev
        ? {
            ...prev,
            backlog: prev.backlog.filter((r) => r !== rec),
            discover: prev.discover.filter((r) => r !== rec),
          }
        : prev,
    );

  const dismiss = async (rec: Recommendation) => {
    if (!rec.igdbId) return;
    hidden.current.add(rec.igdbId);
    removeLocally(rec);
    try {
      await recommendationApi.dismiss(rec.igdbId, rec.title);
      // The next best game takes its place.
      void refresh();
      toast({
        duration: 6000,
        render: ({ onClose }) => (
          <Box role="status" bg="gray.800" color="white" px={4} py={3} borderRadius="lg" boxShadow="lg">
            <HStack spacing={4} justify="space-between">
              <Text fontSize="sm">We won't suggest {rec.title} again.</Text>
              <Button
                size="sm"
                colorScheme="purple"
                onClick={() => {
                  onClose();
                  undoDismiss(rec);
                }}
              >
                Undo
              </Button>
            </HStack>
          </Box>
        ),
      });
    } catch (err) {
      hidden.current.delete(rec.igdbId);
      toast({ title: "Couldn't hide that game", description: getErrorMessage(err), status: "error" });
      refresh();
    }
  };

  const undoDismiss = async (rec: Recommendation) => {
    if (!rec.igdbId) return;
    await recommendationApi.undoDismiss(rec.igdbId);
    hidden.current.delete(rec.igdbId);
    refresh();
  };

  const addToLibrary = async (rec: Recommendation) => {
    if (!rec.igdbId) return;
    try {
      await addGame({
        igdbId: rec.igdbId,
        title: rec.title,
        description: "",
        imageURL: rec.imageURL ?? "",
        exePath: "",
        tags: rec.genres,
        progressStatus: "plan",
      });
      refresh();
    } catch (err) {
      toast({ title: "Couldn't add game", description: getErrorMessage(err), status: "error" });
    }
  };

  const startPlaying = async (rec: Recommendation) => {
    if (!rec.gameId) return;
    try {
      await updateStatus(rec.gameId, "playing", { silent: true });
      removeLocally(rec);
      toast({ title: `Marked ${rec.title} as Playing`, description: "It's in Continue playing on your Library now.", status: "success", duration: 4000 });
    } catch (err) {
      toast({ title: "Couldn't update status", description: getErrorMessage(err), status: "error" });
    }
  };

  return { data, loading, error, refresh, dismiss, undoDismiss, addToLibrary, startPlaying };
}
