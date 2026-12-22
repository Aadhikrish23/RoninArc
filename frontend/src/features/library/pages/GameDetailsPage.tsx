/* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
import { GameDetailsSkeleton } from "../../../shared/components/Skeletons";
import {
  Box,
  Flex,
  Heading,
  Tag,
  Text,
  useColorModeValue,
  useToast,
} from "@chakra-ui/react";
import { ArrowBackIcon } from "@chakra-ui/icons";

import { Button } from "@chakra-ui/react";

import Crumbs from "../../../shared/components/Crumbs";
import { useNavigate } from "../../../shared/runtime/router";

import { useLocation, useParams } from "../../../shared/runtime/router";
import { keyframes } from "@emotion/react";

import { useGameDetails } from "../hooks/useGameDetails";

import GameDetailHero from "../components/GameDetailHero";
import GameStats from "../components/GameStats";
import GameScreenshots from "../components/GameScreenshots";
import { useLibrary } from "../hooks/useLibrary";
import UserGameStats from "../components/UserGameStats";
import DuplicateNotice from "../components/DuplicateNotice";
import { useEffect, useState, useRef, useCallback } from "react";
import type { Status } from "../types/library";
import { eventBus } from "../../../shared/events/EventBus";
import { useCollection } from "../../collections/hooks/useCollections";
import { useReview } from "../../reviews/hooks/useReview";
import { usePlaySession } from "../../playSession/hooks/usePlaySession";
import * as reviewApi from "../../reviews/api/reviewApi";
import type { Review } from "../../reviews/types/review";
import ReviewModal from "../../reviews/components/ReviewModal";
import NotesSection from "../../notes/components/NotesSection";
import { useNotes } from "../../notes/hooks/useNotes";

import { useLaunchGame } from "../../library/hooks/useLaunchGame";

import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogContent,
  AlertDialogOverlay,
  VStack,
} from "@chakra-ui/react";

const fromCard = keyframes`from { opacity: 0; transform: scale(.94); }`;

export default function GameDetailsPage() {
  const { igdbId } = useParams();
  const location = useLocation();
  const aboutText = useColorModeValue("gray.600", "gray.400");

  const {
    games,
    fetchLibrary,
    addGame,
    updateStatus,
    deleteGame,
    refreshGame,
  } = useLibrary();
  const {
    collections,
    fetchCollections,
    addGameToCollection,
    removeGameFromCollection,
  } = useCollection();
  const { loadGameStats, gameStats } = usePlaySession();
  const { launchGame, openLaunchModal, runningGames } = useLaunchGame();
  const navigate = useNavigate();
  const toast = useToast();

  const [userReview, setUserReview] = useState<Review | null>(null);

  const [isDeleteAlertOpen, setIsDeleteAlertOpen] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [isRemoveGameOpen, setIsRemoveGameOpen] = useState(false);
  const cancelRemoveRef = useRef<HTMLButtonElement>(null);

  const isMongoId = /^[0-9a-fA-F]{24}$/.test(igdbId || "");
  const libraryGame = isMongoId
    ? (games.find((g) => g._id === igdbId) ?? null)
    : (games.find((g) => g.igdbId === Number(igdbId)) ?? null);

  const { game, loading, error } = useGameDetails(igdbId, libraryGame);
  const { notes, loading: notesLoading, saving: notesSaving, addNote, editNote, removeNote } = useNotes(libraryGame?._id);

  const handleAddGame = async () => {
    if (!game) return;

    await addGame({
      igdbId: game.id,
      title: game.name,
      description: game.description,
      imageURL: game.imageURL,
      exePath: "",
      tags: game.genres,
      progressStatus: "plan",
    });
  };

  const handleDeleteGame = async (gameId: string) => {
    await deleteGame(gameId);
    toast({
      title: "Game Removed",
      description: "Game has been removed from library.",
      status: "success",
      duration: 2000,
      isClosable: true,
    });
    // Back to where you came from (All Games, a collection); a direct visit lands on the library.
    if (location.key !== "default") navigate(-1);
    else navigate("/library");
  };

  const STATUS_NAMES: Record<string, string> = {
    none: "No status", plan: "Plan to Play", playing: "Playing", paused: "Paused", completed: "Completed", dropped: "Dropped",
  };
  const handleStatusChange = async (gameId: string, status: Status) => {
    await updateStatus(gameId, status, { silent: status !== "completed" });
    // The status menu closes silently otherwise; collection changes already confirm with a toast.
    if (status !== "completed") toast({ title: `Marked as ${STATUS_NAMES[status] ?? status}`, status: "success", duration: 2000, isClosable: true });
  };

  const updateGameRating = async (gameId: string, rating: number | null) => {
    await refreshGame(gameId);
    if (rating === null) {
      setUserReview(null);
    } else {
      try {
        const rev = await reviewApi.getReview(gameId);
        setUserReview(rev);
      } catch {
        setUserReview(null);
      }
    }
  };

  const {
    reviewGame,
    currentReview,
    openReviewModal,
    closeReviewModal,
    saveReview,
  } = useReview(updateGameRating);

  const handleReviewClick = () => {
    if (libraryGame) {
      openReviewModal(libraryGame);
    }
  };

  const handleDeleteReviewClick = () => {
    setIsDeleteAlertOpen(true);
  };

  const handleConfirmDeleteReview = async () => {
    setIsDeleteAlertOpen(false);
    if (!libraryGame) return;
    try {
      await reviewApi.deleteReview(libraryGame._id);
      await updateGameRating(libraryGame._id, null);
      toast({
        title: "Review Deleted",
        status: "success",
        duration: 2000,
        isClosable: true,
      });
    } catch (error) {
      console.error("Failed to delete review", error);
      toast({
        title: "Error",
        description: "Failed to delete review",
        status: "error",
        duration: 2000,
        isClosable: true,
      });
    }
  };

  useEffect(() => {
    // Collections live in a shared context that only the Library page used to
    // load, so a direct visit/refresh here showed an empty "Add To Collection".
    Promise.all([fetchLibrary(), fetchCollections()]);
  }, []);

  const fetchReviewAndStats = useCallback(async () => {
    if (libraryGame?._id) {
      try {
        const rev = await reviewApi.getReview(libraryGame._id);
        setUserReview(rev);
      } catch {
        setUserReview(null);
      }
      await loadGameStats(libraryGame._id);
    } else {
      setUserReview(null);
    }
  }, [libraryGame, loadGameStats]);

  useEffect(() => {
    fetchReviewAndStats();
  }, [fetchReviewAndStats]);

  useEffect(() => {
    const unsubscribeReview = eventBus.subscribe("review.updated", () => {
      fetchReviewAndStats();
    });
    const unsubscribeLibrary = eventBus.subscribe("library.updated", () => {
      fetchReviewAndStats();
    });
    return () => {
      unsubscribeReview();
      unsubscribeLibrary();
    };
  }, [fetchReviewAndStats]);

  // Arriving from Home's opening card, the details were warmed up while it grew: if they are not here yet, stay calm, no skeleton flash.
  if (loading) return (location.state as { fromCard?: boolean } | null)?.fromCard ? <Box minH="100vh" /> : <GameDetailsSkeleton />;

  if (error || !game) {
    return (
      <Box p={8}>
        <Text color="red.500">{error ?? "Game not found"}</Text>
      </Box>
    );
  }

  return (
    <Box
      maxW="1400px"
      mx="auto"
      px={6}
      py={8}
      // Opened from the card on Home: grow out of it.
      animation={(location.state as { fromCard?: boolean } | null)?.fromCard ? `${fromCard} .55s cubic-bezier(.2,.8,.2,1) backwards` : undefined}
    >
      <Crumbs items={[{ label: "Library", to: "/library" }, { label: "All games", to: "/library/browse" }, { label: game?.name ?? libraryGame?.title ?? "Game" }]} />
      <Flex justify="space-between" mb={6}>
        <Button
          leftIcon={<ArrowBackIcon />}
          variant="ghost"
          onClick={() => navigate(-1)}
        >
          Back
        </Button>

        {!libraryGame && (
          <Button colorScheme="purple" onClick={handleAddGame}>
            Add to library
          </Button>
        )}
      </Flex>
      {/* Hero */}
      <GameDetailHero game={game} />
      {libraryGame && <DuplicateNotice game={libraryGame} />}
      <UserGameStats
    game={libraryGame}
    onReview={handleReviewClick}
    onDeleteReview={handleDeleteReviewClick}
    review={userReview}
    playtimeHours={gameStats?.totalHours ?? 0}
    lastPlayed={gameStats?.lastPlayed ?? null}
    onDelete={() => setIsRemoveGameOpen(true)}
    onStatusChange={handleStatusChange}
    collections={collections}
    onAddToCollection={addGameToCollection}
    onRemoveFromCollection={removeGameFromCollection}
    onLaunch={() => {
        if (libraryGame) {
            void launchGame(libraryGame);
        }
    }}
    onChangeLaunchPath={() => {
        if (libraryGame) openLaunchModal(libraryGame);
    }}
    isRunning={
        libraryGame
            ? runningGames.has(libraryGame._id)
            : false
    }
/>
      {/* Notes: yours, so they come before the store description */}
      {libraryGame && (
        <NotesSection
          notes={notes}
          loading={notesLoading}
          saving={notesSaving}
          onAdd={addNote}
          onDelete={removeNote}
          onEdit={editNote}
        />
      )}

      {/* Stats */}
      <GameStats game={game} />

      {/* Description */}
      <Box mt={10}>
        <Heading size="md" mb={4}>
          About
        </Heading>

        <Text color={aboutText} lineHeight="1.8" whiteSpace="pre-wrap" maxW="75ch">
          {game.description}
        </Text>
      </Box>

      {/* Facts about the game, in one block */}
      <Box mt={10}>
        <Heading size="md" mb={4}>
          Details
        </Heading>

        <VStack align="stretch" spacing={4}>
          {(
            [
              ["Genres", game.genres],
              ["Developers", game.developers],
              ["Publishers", game.publishers],
              ["Tags", game.tags],
            ] as [string, string[]][]
          )
            .filter(([, items]) => items.length > 0)
            .map(([label, items]) => (
              <Flex key={label} gap={4} align="baseline" direction={{ base: "column", md: "row" }}>
                <Text w="110px" flexShrink={0} fontSize="sm" color="ink.mute">
                  {label}
                </Text>
                <Flex wrap="wrap" gap={2}>
                  {items.map((item) => (
                    <Tag key={item}>{item}</Tag>
                  ))}
                </Flex>
              </Flex>
            ))}
        </VStack>
      </Box>

      {/* Website */}
      {game.website && (
        <Box mt={10}>
          <Heading size="md" mb={4}>
            Official website
          </Heading>

          <Text
            as="a"
            href={game.website}
            target="_blank"
            rel="noreferrer"
            color="purple.600"
            _dark={{ color: "purple.300" }}
            textDecoration="underline"
          >
            {game.website}
          </Text>
        </Box>
      )}

      {/* Screenshots */}
      <GameScreenshots screenshots={game.screenshots} />

      <ReviewModal
        game={reviewGame}
        review={currentReview}
        isOpen={!!reviewGame}
        onClose={closeReviewModal}
        onSave={saveReview}
        onDelete={async () => {
          closeReviewModal();
          setIsDeleteAlertOpen(true);
        }}
      />

      <AlertDialog
        isOpen={isDeleteAlertOpen}
        leastDestructiveRef={cancelRef}
        onClose={() => setIsDeleteAlertOpen(false)}
      >
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="lg" fontWeight="bold">
              Delete review?
            </AlertDialogHeader>

            <AlertDialogBody>This action cannot be undone.</AlertDialogBody>

            <AlertDialogFooter>
              <Button
                ref={cancelRef}
                onClick={() => setIsDeleteAlertOpen(false)}
              >
                Cancel
              </Button>
              <Button
                colorScheme="red"
                onClick={handleConfirmDeleteReview}
                ml={3}
              >
                Delete
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>

      <AlertDialog
        isOpen={isRemoveGameOpen}
        leastDestructiveRef={cancelRemoveRef}
        onClose={() => setIsRemoveGameOpen(false)}
      >
        <AlertDialogOverlay>
          <AlertDialogContent>
            <AlertDialogHeader fontSize="lg" fontWeight="bold">
              Remove {game.name} from your library?
            </AlertDialogHeader>

            <AlertDialogBody>
              You can add it back later, but its review, notes and collection memberships will be gone.
            </AlertDialogBody>

            <AlertDialogFooter>
              <Button ref={cancelRemoveRef} onClick={() => setIsRemoveGameOpen(false)}>
                Cancel
              </Button>
              <Button
                colorScheme="red"
                ml={3}
                onClick={async () => {
                  setIsRemoveGameOpen(false);
                  if (libraryGame) await handleDeleteGame(libraryGame._id);
                }}
              >
                Remove
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogOverlay>
      </AlertDialog>
    </Box>
  );
}
