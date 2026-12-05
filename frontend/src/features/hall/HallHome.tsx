import { Box, Button, Flex, Heading, HStack, Text, useColorMode } from "@chakra-ui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { getDashboardOverview } from "../dashboard/api/dashboardApi";
import { useLibrary } from "../library/hooks/useLibrary";
import { useLaunchGame } from "../library/hooks/useLaunchGame";
import type { Game } from "../library/types/library";
import { canLaunchGames } from "../../shared/utils/runtime";
import { coverImage } from "../../shared/utils/placeholderImage";
import LoadError from "../../shared/components/LoadError";
import { createHallScene, hueOf, type HallGame, type HallScene } from "./hallScene";

const RED = "#e5322d";

const toHall = (g: Game): HallGame => ({ _id: g._id, title: g.title, imageURL: g.imageURL, progressStatus: g.progressStatus, hue: hueOf(g.title) });
const byRecent = (a: Game, b: Game) => (b.updatedAt || "").localeCompare(a.updatedAt || "");
const STATUS_LABEL: Record<string, string> = { plan: "Plan to play", playing: "Playing", paused: "Paused", completed: "Completed", dropped: "Dropped", none: "" };

function hoursText(minutes?: number) {
  if (!minutes || minutes <= 0) return null;
  return minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes)} min`;
}

/**
 * Home, in the Hall style: the game you're playing stands on a turntable in a small 3D room and the
 * next games from the backlog wait behind it. The 3D is the stage; every action is also a normal
 * button, so nothing depends on pointing at a 3D object.
 */
export default function HallHome() {
  const { games, loading, error, fetchLibrary } = useLibrary();
  const { launchGame } = useLaunchGame();
  const navigate = useNavigate();
  const { colorMode } = useColorMode();
  const dark = colorMode === "dark";
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<HallScene | null>(null);
  const [ready, setReady] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [heroIdx, setHeroIdx] = useState(0);
  // Real time played comes from recorded play sessions (the game's own `playtime` field is the time it takes to finish).
  const [minutes, setMinutes] = useState<Record<string, number>>({});
  useEffect(() => {
    getDashboardOverview().then((o) => setMinutes(o.playtime.minutesByGame ?? {})).catch(() => undefined);
  }, []);
  const [hover, setHover] = useState<{ title: string; x: number; y: number } | null>(null);

  // Up to 7 games: the one on the turntable and six around it. Playing games come first, most played first.
  // If there are fewer than 7, the gaps are filled with games planned to play, then paused ones.
  const deck = useMemo(() => {
    const by = (status: string) => games.filter((g) => g.progressStatus === status);
    const playing = by("playing").sort((a, b) => (minutes[b._id] ?? 0) - (minutes[a._id] ?? 0) || byRecent(a, b));
    const filler = [...by("plan").sort(byRecent), ...by("paused").sort(byRecent)];
    const picked = [...playing, ...filler].slice(0, 7);
    // Nothing playing, planned or paused (all finished or unsorted): still show something.
    return picked.length ? picked : [...games].sort(byRecent).slice(0, 7);
  }, [games, minutes]);
  const idx = Math.min(heroIdx, Math.max(deck.length - 1, 0));
  const hero = deck[idx] ?? null;
  const backlog = useMemo(() => deck.filter((g) => g._id !== hero?._id), [deck, hero]);
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const byId = useMemo(() => new Map(games.map((g) => [g._id, g])), [games]);
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  // Games added elsewhere (Steam sync, the assistant, another page) show up when Home is opened.
  useEffect(() => {
    void fetchLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const openGame = (g: Game) => navigate(g.igdbId ? `/library/game/${g.igdbId}` : "/library");

  // One scene for the page's life; it is rebuilt only if the page remounts.
  useEffect(() => {
    if (!host.current) return;
    const s = createHallScene({
      host: host.current,
      dark,
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      onPick: (id) => {
        // A case behind the turntable steps forward onto it.
        const at = deckRef.current.findIndex((d) => d._id === id);
        if (at >= 0) setHeroIdx(at);
      },
      onHover: (id, x, y) => {
        const g = id ? byIdRef.current.get(id) : null;
        setHover(g ? { title: g.title, x, y } : null);
      },
    });
    if (!s) {
      setUnsupported(true);
      return;
    }
    scene.current = s;
    setReady(true);
    return () => {
      s.dispose();
      scene.current = null;
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (ready) scene.current?.setHero(hero ? toHall(hero) : null);
  }, [ready, hero]);
  useEffect(() => {
    if (ready) scene.current?.setBacklog(backlog.map(toHall));
  }, [ready, backlog]);
  useEffect(() => {
    if (ready) scene.current?.setDark(dark);
  }, [ready, dark]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowRight") setHeroIdx((i) => (deckRef.current.length ? (i + 1) % deckRef.current.length : 0));
      if (e.key === "ArrowLeft") setHeroIdx((i) => (deckRef.current.length ? (i - 1 + deckRef.current.length) % deckRef.current.length : 0));
      if (e.key === "Enter" && hero && canLaunchGames() && document.activeElement === document.body) void launchGame(hero);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hero, launchGame]);

  const ink = dark ? "white" : "gray.900";
  const mute = dark ? "gray.400" : "gray.600";
  const played = hoursText(hero ? minutes[hero._id] : undefined);

  if (error && !games.length) return <LoadError title="Couldn't load your games" message={error} onRetry={fetchLibrary} />;

  return (
    <Box position="relative" overflow="hidden" h="calc(100dvh - 65px)" minH="520px" bg={dark ? "#0e0e10" : "#e4e1d9"}>
      {/* The 3D stage. aria-hidden: everything it shows is also available as text and buttons. */}
      <Box ref={host} position="absolute" inset={0} aria-hidden="true" />

      {unsupported && hero && (
        <Flex position="absolute" inset={0} align="center" justify="center" pb={40}>
          <Box w="220px" aspectRatio="3 / 4" borderRadius="md" bgImage={coverImage(hero.imageURL) ? `url(${coverImage(hero.imageURL)})` : undefined} bgSize="cover" bgPos="center" bg={`hsl(${hueOf(hero.title)} 34% 25%)`} />
        </Flex>
      )}

      {loading && !games.length && (
        <Flex position="absolute" inset={0} align="center" justify="center" color={mute}>
          Loading your library…
        </Flex>
      )}

      {!loading && !games.length && (
        <Flex position="absolute" inset={0} align="center" justify="center" direction="column" gap={3} color={ink} textAlign="center" px={6}>
          <Heading size="lg">Your library is empty</Heading>
          <Text color={mute}>Add a game, or connect Steam or Epic in Settings, and it will stand here.</Text>
          <Button bg={RED} color="white" _hover={{ bg: "#f04540" }} onClick={() => navigate("/library")}>
            Go to Library
          </Button>
        </Flex>
      )}

      {hero && (
        <Box position="absolute" left={{ base: 5, md: 12 }} bottom={{ base: 24, md: 16 }} maxW="min(520px, 92vw)" color={ink}>
          <Text fontSize="11px" fontWeight={700} letterSpacing="0.14em" textTransform="uppercase" color={mute}>
            {hero.progressStatus === "playing" ? "Continue playing" : STATUS_LABEL[hero.progressStatus] || "Your library"}
          </Text>
          <Heading as="h1" mt={2} fontWeight={800} lineHeight={0.95} letterSpacing="-0.04em" fontSize={{ base: "40px", md: "64px" }} noOfLines={3}>
            {hero.title}
          </Heading>
          <HStack mt={4} spacing={7} color={mute} fontSize="13px" flexWrap="wrap">
            {played && (
              <Box>
                <Text color={ink} fontSize="22px" fontWeight={700} lineHeight={1.1}>
                  {played}
                </Text>
                played
              </Box>
            )}
            {hero.provider && hero.provider !== "manual" && (
              <Box>
                <Text color={ink} fontSize="22px" fontWeight={700} lineHeight={1.1} textTransform="capitalize">
                  {hero.provider}
                </Text>
                platform
              </Box>
            )}
          </HStack>
          <HStack mt={6} spacing={3}>
            {canLaunchGames() && (
              <Button bg={RED} color="white" _hover={{ bg: "#f04540" }} _active={{ bg: "#c82a26" }} onClick={() => void launchGame(hero)}>
                Resume
              </Button>
            )}
            <Button variant="outline" borderColor={dark ? "whiteAlpha.400" : "blackAlpha.400"} color={ink} _hover={{ bg: dark ? "whiteAlpha.200" : "blackAlpha.100" }} onClick={() => openGame(hero)}>
              Open game
            </Button>
          </HStack>
        </Box>
      )}

      {hover && (
        <Box position="fixed" left={Math.min(hover.x + 16, window.innerWidth - 220)} top={hover.y + 14} pointerEvents="none" zIndex={20} bg={dark ? "gray.800" : "white"} color={ink} borderWidth="1px" borderColor={dark ? "whiteAlpha.300" : "blackAlpha.200"} borderRadius="md" px={3} py={2} fontSize="14px" fontWeight={600}>
          {hover.title}
        </Box>
      )}
    </Box>
  );
}
