import { GameGridSkeleton } from "../../../shared/components/Skeletons";
import { isInstalled } from "../utils/launch";
import {
  Box,
  Heading,
  Flex,
  Select,
  Input,
  IconButton,
  ButtonGroup,
  SimpleGrid,
  VStack,
  HStack,
  Text,
  useColorModeValue,
  Button,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverBody,
  PopoverArrow,
  FormControl,
  FormLabel,
} from "@chakra-ui/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigationType, useSearchParams } from "../../../shared/runtime/router";
import { FiGrid, FiList } from "react-icons/fi";

import GameCard from "../components/GameCard";
import GameListRow from "../components/GameListRow";
import ReviewModal from "../../reviews/components/ReviewModal";
import CreateCollectionModal from "../../collections/components/CreateCollectionModal";

import { useLibrary } from "../hooks/useLibrary";
import { useReview } from "../../reviews/hooks/useReview";
import { useCollection } from "../../collections/hooks/useCollections";
import { useLaunchGame } from "../hooks/useLaunchGame";
import { matchesTitle } from "../utils/titleSearch";
import Crumbs from "../../../shared/components/Crumbs";
import LoadError from "../../../shared/components/LoadError";
import { host } from "../../../shared/runtime/host";

const readPref = (key: string) => {
  try {
    return localStorage.getItem(`roninarc.${key}`);
  } catch {
    return null;
  }
};
const writePref = (key: string, value: string) => {
  try {
    localStorage.setItem(`roninarc.${key}`, value);
  } catch {
    // storage unavailable (private window): just don't remember
  }
};

export default function BrowsePage() {
  const {
    games,
    loading,
    error,
    fetchLibrary,
    updateStatus,
    refreshGame,
  } = useLibrary();
  const {
    fetchCollections,
    createCollection,
  } = useCollection();

  // View and sort are remembered between visits (per browser).
  const [viewMode, setViewMode] = useState<"grid" | "list">(() => (readPref("browse.view") === "list" ? "list" : "grid"));

  // Filters State
  const [searchText, setSearchText] = useState("");
  // The Dashboard links here with ?status=plan etc.
  const [searchParams] = useSearchParams();
  const [selectedProgress, setSelectedProgress] = useState(searchParams.get("status") || readPref("browse.progress") || "all");
  useEffect(() => writePref("browse.progress", selectedProgress), [selectedProgress]);
  const [selectedOwnership, setSelectedOwnership] = useState("all");
  const [selectedInstallation, setSelectedInstallation] = useState("all");
  const [sortBy, setSortBy] = useState(() => readPref("browse.sort") || "title-asc");
  useEffect(() => writePref("browse.view", viewMode), [viewMode]);
  useEffect(() => writePref("browse.sort", sortBy), [sortBy]);
  // Coming back (the mouse's Back button, Alt+Left) to this list puts you where you were: the same number of games loaded
  // and the same place on the page. Opening the list afresh starts at the top.
  const navType = useNavigationType();
  const saved = useRef<{ count: number; y: number } | null>(
    (() => {
      try {
        const raw = navType === "POP" ? sessionStorage.getItem("browse.place") : null;
        return raw ? (JSON.parse(raw) as { count: number; y: number }) : null;
      } catch {
        return null;
      }
    })(),
  );
  const [visibleCount, setVisibleCount] = useState(saved.current?.count ?? 24);
  const place = useRef({ count: visibleCount, y: 0 });
  place.current.count = visibleCount;
  useEffect(() => {
    const keep = () => {
      place.current.y = window.scrollY;
      try {
        sessionStorage.setItem("browse.place", JSON.stringify(place.current));
      } catch {
        /* private mode: the place is just not kept */
      }
    };
    window.addEventListener("scroll", keep, { passive: true });
    return () => {
      window.removeEventListener("scroll", keep);
      // The page can already be back at the top when this runs; the last scroll event has the real place.
      try {
        sessionStorage.setItem("browse.place", JSON.stringify({ count: place.current.count, y: place.current.y }));
      } catch {
        /* ignore */
      }
    };
  }, []);
  const moreRef = useRef<HTMLDivElement | null>(null);

  // Modals State
  const { launchGame, runningGames } = useLaunchGame();
  const [isCreateCollectionOpen, setIsCreateCollectionOpen] = useState(false);

  const bg = useColorModeValue("gray.50", "gray.900");

  const updateGameRating = (gameId: string) => {
    refreshGame(gameId);
  };

  const {
    reviewGame,
    currentReview,
    closeReviewModal,
    saveReview,
    deleteReview: deleteReviewHandler,
  } = useReview(updateGameRating);

  useEffect(() => {
    fetchLibrary();
    fetchCollections();
  }, [fetchLibrary, fetchCollections]);

  // Filtered & Sorted Games list
  const filteredGames = useMemo(() => {
    return games.filter((game) => {
      // 1. Progress Status
      const matchProgress =
        selectedProgress === "all" || game.progressStatus === selectedProgress;

      // 2. Search Text
      const matchSearch = matchesTitle(game.title, searchText);

      // 3. Ownership
      const isOwned = game.providers && Object.keys(game.providers).length > 0;
      const matchOwnership =
        selectedOwnership === "all" ||
        (selectedOwnership === "steam" && !!game.providers?.steam) ||
        (selectedOwnership === "epic" && !!game.providers?.epic) ||
        (selectedOwnership === "manual" && !isOwned);

      // 4. Installation
      const installed = isInstalled(game);
      const matchInstallation =
        selectedInstallation === "all" ||
        (selectedInstallation === "installed" && installed) ||
        (selectedInstallation === "uninstalled" && !installed);

      return (
        matchProgress && matchSearch && matchOwnership && matchInstallation
      );
    });
  }, [
    games,
    selectedProgress,
    searchText,
    selectedOwnership,
    selectedInstallation,
  ]);

  const sortedGames = useMemo(() => {
    const result = [...filteredGames];
    // "The Legend of Zelda" sorts under L, the way shelves do.
    const sortKey = (title: string) => title.replace(/^(the|a|an)\s+/i, "");
    if (sortBy === "title-asc") {
      result.sort((a, b) => sortKey(a.title).localeCompare(sortKey(b.title)));
    } else if (sortBy === "title-desc") {
      result.sort((a, b) => sortKey(b.title).localeCompare(sortKey(a.title)));
    } else if (sortBy === "date-desc") {
      result.sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    } else if (sortBy === "date-asc") {
      result.sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      );
    } else if (sortBy === "rating-desc") {
      result.sort((a, b) => (b.rating || 0) - (a.rating || 0));
    } else if (sortBy === "rating-asc") {
      // Lowest rated first; unrated games go last, not first.
      const r = (g: { rating?: number | null }) => (typeof g.rating === "number" ? g.rating : Infinity);
      result.sort((a, b) => r(a) - r(b));
    }
    return result;
  }, [filteredGames, sortBy]);
  const activeExtra = (selectedOwnership !== "all" ? 1 : 0) + (selectedInstallation !== "all" ? 1 : 0);
  const visibleGames = useMemo(
    () => sortedGames.slice(0, visibleCount),
    [sortedGames, visibleCount],
  );

  useEffect(() => {
    const el = moreRef.current;
    if (!el) return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisibleCount((v) => v + 24);
      },
      { rootMargin: "600px 0px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [visibleCount, sortedGames.length]);

  // Back to the list: scroll to where it was once the games are drawn.
  useLayoutEffect(() => {
    const at = saved.current;
    if (!at || loading || games.length === 0) return;
    saved.current = null;
    window.scrollTo(0, at.y);
  }, [loading, games.length]);

  return (
    <Box minH="100vh" bg={bg}>
      {/* Extra bottom space so the floating assistant button never covers the last row's status. */}
      <Box maxW="1400px" mx="auto" px={6} pt={8} pb={24}>
        <Crumbs items={[{ label: "Library", to: "/library" }, { label: "All games" }]} />
        {/* Back navigation & Header */}
        <Flex align="center" gap={4} mb={6}>
          <Heading as="h1" size="lg">All Games</Heading>
          {!loading && games.length > 0 && (
            <Text color="ink.mute" fontSize="sm" aria-live="polite">
              {sortedGames.length === games.length
                ? `${games.length} ${games.length === 1 ? "game" : "games"}`
                : `${sortedGames.length} of ${games.length} games`}
            </Text>
          )}
        </Flex>

        {/* Filters Toolbar */}
        <Flex justify="space-between" align="center" wrap="wrap" gap={4} mb={8}>
          <HStack spacing={4} wrap="wrap" flex={1}>
            <Input
              placeholder="Search library..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              maxW="200px"
              bg={useColorModeValue("white", "gray.800")}
            />
            <Select
              value={selectedProgress}
              onChange={(e) => setSelectedProgress(e.target.value)}
              w="auto"
              minW="140px"
              aria-label="Progress"
              bg={useColorModeValue("white", "gray.800")}
            >
              <option value="all">All statuses</option>
              <option value="none">No status</option>
              <option value="plan">Plan to Play</option>
              <option value="playing">Playing</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
              <option value="dropped">Dropped</option>
            </Select>
            <Popover placement="bottom-start">
              <PopoverTrigger>
                <Button variant="outline" aria-label={activeExtra ? `More filters (${activeExtra} on)` : "More filters"}>
                  More filters{activeExtra ? ` (${activeExtra})` : ""}
                </Button>
              </PopoverTrigger>
              <PopoverContent w="260px">
                <PopoverArrow />
                <PopoverBody>
                  <VStack spacing={3} align="stretch">
                <FormControl>
                  <FormLabel fontSize="sm">Source</FormLabel>
            <Select
                  value={selectedOwnership}
                  onChange={(e) => setSelectedOwnership(e.target.value)}
                  aria-label="Ownership"
                  bg={useColorModeValue("white", "gray.800")}
                >
                  <option value="all">All sources</option>
                  <option value="steam">From Steam</option>
                  <option value="epic">From Epic</option>
                  <option value="manual">Added by me</option>
                </Select>
                </FormControl>
                {host.thisPc && (
                <FormControl>
                  <FormLabel fontSize="sm">Installed</FormLabel>
            <Select
                  value={selectedInstallation}
                  onChange={(e) => setSelectedInstallation(e.target.value)}
                  aria-label="Installation"
                  bg={useColorModeValue("white", "gray.800")}
                >
                  <option value="all">Installed or not</option>
                  <option value="installed">Installed</option>
                  <option value="uninstalled">Not installed</option>
                </Select>
                </FormControl>
                )}
                  </VStack>
                </PopoverBody>
              </PopoverContent>
            </Popover>
            <Select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              w="auto"
              minW="170px"
              aria-label="Sort by"
              bg={useColorModeValue("white", "gray.800")}
            >
              <option value="title-asc">Title (A-Z)</option>
              <option value="title-desc">Title (Z-A)</option>
              <option value="date-desc">Date added (newest)</option>
              <option value="date-asc">Date added (oldest)</option>
              <option value="rating-desc">Rating (Highest)</option>
              <option value="rating-asc">Rating (Lowest)</option>
            </Select>
          </HStack>

          {/* Grid/List layout toggle */}
          <ButtonGroup isAttached variant="outline" size="md">
            <IconButton
              icon={<FiGrid />}
              aria-label="Grid View"
              colorScheme={viewMode === "grid" ? "purple" : undefined}
              onClick={() => setViewMode("grid")}
            />
            <IconButton
              icon={<FiList />}
              aria-label="List View"
              colorScheme={viewMode === "list" ? "purple" : undefined}
              onClick={() => setViewMode("list")}
            />
          </ButtonGroup>
        </Flex>

        {loading ? (
          <GameGridSkeleton />
        ) : error ? (
          <LoadError title="Couldn't load your games" message={error} onRetry={fetchLibrary} />
        ) : sortedGames.length === 0 ? (
          <Text color="ink.mute" textAlign="center" py={10}>
            No games found.
          </Text>
        ) : (
          /* Game Grid / List Output */
          <Box w="100%">
            {viewMode === "grid" ? (
              <SimpleGrid
                columns={{ base: 1, sm: 2, md: 3, lg: 4 }}
                spacing={6}
              >
                {visibleGames.map((game) => (
                  <GameCard
                    key={game._id}
                    game={game}
                    onLaunch={launchGame}
                    onStatusChange={updateStatus}
                    isRunning={runningGames.has(game._id)}
                  />
                ))}
              </SimpleGrid>
            ) : (
              <VStack spacing={3} align="stretch">
                {visibleGames.map((game) => (
                  <GameListRow
                    key={game._id}
                    game={game}
                    onLaunch={launchGame}
                    onStatusChange={updateStatus}
                     isRunning={runningGames.has(game._id)}
                  />
                ))}
              </VStack>
            )}
          </Box>
        )}
        {/* More games load by themselves as the end of the list comes into view. */}
        {sortedGames.length > visibleCount && <Box ref={moreRef} h="1px" aria-hidden="true" />}

        {/* Interactive Overlay Modals */}
        <ReviewModal
          game={reviewGame}
          review={currentReview}
          isOpen={!!reviewGame}
          onClose={closeReviewModal}
          onSave={saveReview}
          onDelete={deleteReviewHandler}
        />
        <CreateCollectionModal
          isOpen={isCreateCollectionOpen}
          onClose={() => setIsCreateCollectionOpen(false)}
          onCreate={createCollection}
        />
      </Box>
    </Box>
  );
}
