import { Box, Button, Flex, Heading, HStack, Text, Skeleton } from "@chakra-ui/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router-dom";

import { getDashboardOverview } from "../dashboard/api/dashboardApi";
import libraryApi from "../library/api/libraryApi";
import { useLibrary } from "../library/hooks/useLibrary";
import { useLaunchGame } from "../library/hooks/useLaunchGame";
import { isInstalled, resolveLaunch } from "../library/utils/launch";
import { useProvider } from "../providers/context/ProviderContext";
import noteApi from "../notes/api/noteApi";
import type { Game } from "../library/types/library";
import { canLaunchGames } from "../../shared/utils/runtime";
import { bannerImage, coverImage, PLACEHOLDER_IMAGE } from "../../shared/utils/placeholderImage";
import LoadError from "../../shared/components/LoadError";
import FindGamesDialog from "../library/components/FindGamesDialog";
import { watchPixelRatio } from "../../shared/utils/watchPixelRatio";
import { useRemoteChange } from "../../shared/sync/useRemoteChange";
import { createPlayerScene, type CardRect, type DiscGame, type PlayerScene } from "./playerScene";
import "./HallHome.css";

const RED = "#d62a26";

const byRecent = (a: Game, b: Game) => (b.updatedAt || "").localeCompare(a.updatedAt || "");
const STATUS_ORDER = ["playing", "paused", "plan", "none", "completed", "dropped"];
const STATUS_LABEL: Record<string, string> = { plan: "Plan to play", playing: "Playing", paused: "Paused", completed: "Completed", dropped: "Dropped", none: "" };

function hoursText(minutes: number) {
  if (minutes <= 0) return "0 h";
  return minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes)} min`;
}

/** The card's rank: finished games are Cleared, the rest climb with real time played. */
function rankOf(game: Game, minutes: number): [string, string] {
  if (game.progressStatus === "completed") return ["Cleared", RED];
  if (minutes >= 30 * 60) return ["Gold", "#d9ac3f"];
  if (minutes >= 10 * 60) return ["Silver", "#c3c8d2"];
  if (minutes >= 60) return ["Bronze", "#b87a4b"];
  return ["New", "#6f737b"];
}

// The store you would play it through: the one the launch uses, else one that has it installed, else the one it came from.
// (A game bought on both Steam and Epic keeps a single "first added" provider, which is not always the right one.)
const platformOf = (g: Game) => {
  const key = resolveLaunch(g).provider ?? Object.entries(g.providers || {}).find(([, p]) => p.installed)?.[0] ?? (g.provider !== "manual" ? g.provider : undefined);
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : "PC";
};
const art = (g: Game) => coverImage(g.imageURL) ?? PLACEHOLDER_IMAGE;
const cssUrl = (url: string) => `url("${url.replace(/"/g, "%22")}")`;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where everything stands, from the stage size and how many cards flank the middle one. */
function arrange(W: number, H: number, flanking: number) {
  const compact = W < 900;
  const h = compact ? Math.min(H * 0.48, W * 0.7) : Math.min(H * 0.48, W * 0.24);
  const w = h / 1.4;
  const middle = compact ? W / 2 : W * 0.525;
  // With only one or two neighbours there is room for bigger ones.
  const sh = h * (flanking <= 2 ? 0.76 : 0.64), sw = sh / 1.4;
  const first = w / 2 + sw * 0.58;
  const step = Math.min(sw * 1.03, (W - middle - sw / 2 - 24 - first) / 2);
  // An odd one out goes on the right, and everything moves left so the row stays centred.
  const odd = flanking % 2 === 1;
  const shift = compact || !odd ? 0 : flanking === 1 ? (first + sw / 2 - w / 2) / 2 : step / 2;
  const cx = middle - shift;
  const card: CardRect = { left: cx - w / 2, top: H * 0.07, w, h };
  const sides = Array.from({ length: flanking }, (_, k) => {
    const side = (k % 2 === 0) === odd ? 1 : -1, n = Math.floor(k / 2);
    const ch = sh * (1 - n * 0.07), cw = ch / 1.4;
    return {
      left: cx + side * (first + n * step) - cw / 2,
      top: card.top + (h - sh) * (0.62 - n * 0.13),
      width: cw,
      height: ch,
      transform: `perspective(1400px) rotateY(${-side * (16 + n * 6)}deg)`,
      zIndex: 30 - n,
    };
  });
  const gathered = { left: card.left + w * 0.18, top: card.top + h * 0.12, width: w * 0.64, height: h * 0.64, transform: "none", zIndex: 10 };
  const py = card.top + h + Math.max(80, H * 0.11) * 0.45, pw = w * 1.15;
  const podium = { left: cx - pw / 2, top: py - pw * 0.08, width: pw, height: pw * 0.16 };
  const ring = { left: cx - pw * 0.62, top: py - pw * 0.15, width: pw * 1.24, height: pw * 0.3 };
  return { compact, card, sides, gathered, podium, ring };
}

type Phase = "idle" | "loading" | "playing" | "ejecting";

/**
 * Home: the game you're on is a collector card with its neighbours fanned out beside it, floating over
 * a podium, with a disc player below. Resume opens the card as a case, loads the disc into the player
 * and then starts the game. The 3D is the show; every action is also a normal button.
 */
export default function HallHome() {
  const { games, loading, error, fetchLibrary } = useLibrary();
  const { launchGame, runningGames } = useLaunchGame();
  const { refreshInstallations } = useProvider("steam");
  const [scanning, setScanning] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const navigate = useNavigate();

  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fx = useRef<HTMLDivElement>(null);
  const tilt = useRef<HTMLDivElement>(null);
  const scene = useRef<PlayerScene | null>(null);
  const dealFrom = useRef<DOMRect | null>(null);
  const playingId = useRef<string | null>(null);
  const starting = useRef(false);

  const [size, setSize] = useState({ w: 0, h: 0, d: 1 });
  const [phase, setPhase] = useState<Phase>("idle");
  const [caseShown, setCaseShown] = useState(false);
  const [heroId, setHeroId] = useState<string | null>(null);
  const [flippedId, setFlippedId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);
  // Real time played comes from recorded play sessions (the game's own `playtime` field is the time it takes to finish).
  const [minutes, setMinutes] = useState<Record<string, number>>({});
  const [lastPlayed, setLastPlayed] = useState<Record<string, string>>({});

  // Bumped when a sync brought changes in from another device: what is read below is read again, in place.
  const [remoteTick, setRemoteTick] = useState(0);
  useRemoteChange(() => setRemoteTick((n) => n + 1));

  useEffect(() => {
    getDashboardOverview()
      .then((o) => {
        setMinutes(o.playtime.minutesByGame ?? {});
        setLastPlayed(Object.fromEntries((o.continuePlaying ?? []).flatMap((c) => (c.lastPlayed ? [[c.game._id, c.lastPlayed]] : []))));
      })
      .catch(() => undefined);
  }, [remoteTick]);

  // Only games being played right now and installed on this PC, up to 7, by time played.
  const deck = useMemo(
    () =>
      games
        .filter((g) => isInstalled(g) && g.progressStatus === "playing")
        .sort(
          (a, b) =>
            STATUS_ORDER.indexOf(a.progressStatus || "none") - STATUS_ORDER.indexOf(b.progressStatus || "none") ||
            (minutes[b._id] ?? 0) - (minutes[a._id] ?? 0) ||
            byRecent(a, b),
        )
        .slice(0, 7),
    [games, minutes],
  );
  const hero = deck.find((g) => g._id === heroId) ?? deck[0] ?? null;
  const heroKey = hero?._id;
  const others = deck.filter((g) => g !== hero);
  const flanking = Math.max(0, deck.length - 1);
  const spot = useMemo(() => arrange(size.w, size.h, flanking), [size, flanking]);
  const flipped = flippedId !== null && flippedId === heroKey;

  // Games added elsewhere (Steam sync, the assistant, another page) show up when Home is opened.
  useEffect(() => {
    void fetchLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // "Game details": the card turns over and grows until it fills the screen, and the page opens out of it.
  const openDetails = async (g: Game) => {
    if (opening) return;
    const path = `/library/game/${g.igdbId ?? g._id}`;
    const el = fx.current, box = stage.current;
    if (!el || !box || phase !== "idle" || spot.compact || reducedMotion()) return void navigate(path);
    setOpening(true);
    // The page's details load while the card grows, so there is no empty page when it arrives.
    if (g.igdbId) libraryApi.prefetchGameDbDetails(g.igdbId);
    setFlippedId(g._id);
    tilt.current?.removeAttribute("style");
    const r = el.getBoundingClientRect(), s = box.getBoundingClientRect();
    const dx = s.left + s.width / 2 - (r.left + r.width / 2), dy = s.top + s.height / 2 - (r.top + r.height / 2);
    const fill = Math.max(s.width / r.width, s.height / r.height) * 1.08;
    await el.animate(
      [{ transform: "none" }, { transform: "scale(1.12)", offset: 0.45 }, { transform: `translate(${dx}px, ${dy}px) scale(${fill})` }],
      { duration: 1000, easing: "cubic-bezier(.65,0,.25,1)", fill: "forwards" },
    ).finished.catch(() => undefined);
    if (box.isConnected) navigate(path, { state: { fromCard: true } });
  };

  const failed = Boolean(error && !games.length);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      // A minimised window reports nothing: keep the last layout.
      const d = window.devicePixelRatio;
      if (w && h) setSize((s) => (s.w === w && s.h === h && s.d === d ? s : { w, h, d }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    const stopPixelWatch = watchPixelRatio(measure);
    return () => {
      watch.disconnect();
      stopPixelWatch();
    };
  }, [failed]);

  useEffect(() => {
    if (!canvas.current) return;
    const s = createPlayerScene(canvas.current, reducedMotion());
    scene.current = s;
    return () => {
      s?.dispose();
      scene.current = null;
    };
  }, [failed]);

  // A resized window rebuilds the player and puts everything back on the table.
  useEffect(() => {
    if (!size.w || spot.compact) return;
    scene.current?.layout(size.w, size.h, spot.card);
    playingId.current = null;
    setPhase("idle");
    setCaseShown(false);
  }, [size, spot]);

  useEffect(() => {
    if (!heroKey) return;
    let gone = false;
    noteApi
      .getNotes(heroKey)
      .then((notes) => {
        if (gone) return;
        const newest = [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        setNote({ id: heroKey, text: newest?.content ?? "" });
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [heroKey, remoteTick]);

  // A card picked from the side flies into the middle.
  useLayoutEffect(() => {
    const from = dealFrom.current, el = fx.current;
    dealFrom.current = null;
    if (!from || !el || reducedMotion()) return;
    const r = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (r.left + r.width / 2), dy = from.top + from.height / 2 - (r.top + r.height / 2);
    el.animate([{ transform: `translate(${dx}px,${dy}px) scale(${from.height / r.height})` }, { transform: "none" }], { duration: 850, easing: "cubic-bezier(.2,.8,.2,1)" });
    el.querySelector(".hh-flip")?.animate([{ transform: "rotateY(-180deg)" }, { transform: "rotateY(0deg)" }], { duration: 850, easing: "ease-out" });
  }, [heroKey]);

  const eject = useCallback(async () => {
    playingId.current = null;
    setPhase("ejecting");
    if ((await scene.current?.eject()) === false) return;
    setCaseShown(false);
    setPhase("idle");
  }, []);

  const resume = async () => {
    if (!hero || phase !== "idle" || starting.current || !canLaunchGames()) return;
    starting.current = true;
    try {
      // No saved path yet: the launch dialog has to ask first, so there is nothing to animate.
      const fresh = await libraryApi.getGameById(hero._id).catch(() => hero);
      const path = resolveLaunch(fresh).path;
      // A path whose file is gone also ends in the dialog, not in the animation.
      const found = path && window.electronAPI?.pathExists ? await window.electronAPI.pathExists(path).catch(() => true) : Boolean(path);
      if (!scene.current || spot.compact || !found || runningGames.has(hero._id)) {
        await launchGame(hero);
        return;
      }
      const played = minutes[hero._id] ?? 0;
      const [rank, rankColor] = rankOf(hero, played);
      const printed: DiscGame = { title: hero.title, cover: art(hero), played: hoursText(played), rating: hero.rating ? `${hero.rating}/10` : "-", platform: platformOf(hero), rank, rankColor };
      setHeroId(hero._id);
      setFlippedId(null);
      tilt.current?.removeAttribute("style");
      fx.current?.style.setProperty("--shine", "0");
      setPhase("loading");
      if (!(await scene.current.insert(printed, () => setCaseShown(true)))) return;
      if (await launchGame(hero)) {
        playingId.current = hero._id;
        scene.current?.setPlaying(true);
        setPhase("playing");
      } else {
        // It didn't start (the dialog explains why): put everything back.
        scene.current?.reset();
        setCaseShown(false);
        setPhase("idle");
      }
    } finally {
      starting.current = false;
    }
  };
  const resumeRef = useRef(resume);
  useEffect(() => {
    resumeRef.current = resume;
  });

  // The game was closed: give the disc back.
  const seenRunning = useRef(false);
  useEffect(() => {
    const id = playingId.current;
    if (phase !== "playing" || !id) {
      seenRunning.current = false;
      return;
    }
    if (runningGames.has(id)) seenRunning.current = true;
    else if (seenRunning.current) void eject();
  }, [phase, runningGames, eject]);

  // While a card is growing into its page, a click or Escape takes you there at once.
  useEffect(() => {
    if (!opening) return;
    const finish = () => fx.current?.getAnimations().forEach((a) => a.finish());
    const key = (e: KeyboardEvent) => e.key === "Escape" && finish();
    window.addEventListener("click", finish);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("click", finish);
      window.removeEventListener("keydown", key);
    };
  }, [opening]);

  // A click anywhere hurries the sequence along.
  useEffect(() => {
    if (phase !== "loading" && phase !== "ejecting") return;
    const skip = () => scene.current?.skip();
    window.addEventListener("click", skip);
    return () => window.removeEventListener("click", skip);
  }, [phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (phase !== "idle" || (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable))) return;
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (step && deck.length) {
        const at = Math.max(0, deck.findIndex((g) => g._id === heroKey));
        setHeroId(deck[(at + step + deck.length) % deck.length]._id);
      }
      if (e.key === "Enter" && document.activeElement === document.body) void resumeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, deck, heroKey]);

  // The big card leans towards the pointer and catches the light.
  const onPointerMove = (e: ReactPointerEvent) => {
    const el = fx.current, t = tilt.current;
    if (!el || !t || phase !== "idle" || reducedMotion()) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, over = x >= 0 && x <= 1 && y >= 0 && y <= 1;
    t.style.setProperty("--ry", `${over ? (x - 0.5) * 22 : 0}deg`);
    t.style.setProperty("--rx", `${over ? (0.5 - y) * 16 : 0}deg`);
    el.style.setProperty("--shine", over ? "0.75" : "0");
    el.style.setProperty("--gx", `${x * 100}%`);
    el.style.setProperty("--gy", `${y * 100}%`);
  };

  // Two banner layers that cross-fade when another game is picked.
  const banner = hero ? bannerImage(hero.screenshots?.[0] || hero.imageURL) ?? "" : "";
  const [layers, setLayers] = useState({ urls: ["", ""], front: 0 });
  if (banner && layers.urls[layers.front] !== banner) {
    const front = 1 - layers.front;
    setLayers({ urls: layers.urls.map((u, i) => (i === front ? banner : u)), front });
  }

  if (failed) return <LoadError title="Couldn't load your games" message={error!} onRetry={fetchLibrary} />;

  const played = hero ? minutes[hero._id] ?? 0 : 0;
  const [rankName, rankColor] = hero ? rankOf(hero, played) : ["", "#8d9096"];
  const rating = hero?.rating ? `${hero.rating}/10` : "-";
  const kicker =
    phase === "playing" ? `Playing on ${hero && platformOf(hero) !== "PC" ? platformOf(hero) : "this PC"}`
    : phase === "loading" ? "Loading disc"
    : phase === "ejecting" ? "Ejecting"
    : hero?.progressStatus === "playing" ? "Continue playing"
    : (hero && STATUS_LABEL[hero.progressStatus]) || "Your library";
  const nextRank =
    hero?.progressStatus === "completed" ? "Cleared. Nothing left to rank up."
    : played >= 30 * 60 ? "Gold is the top until you finish it."
    : `${hoursText((played >= 10 * 60 ? 30 : played >= 60 ? 10 : 1) * 60 - played)} to go`;
  const meter = hero?.progressStatus === "completed" ? 100 : Math.min(100, (played / (30 * 60)) * 100);
  const moving = phase === "loading" || phase === "ejecting";
  const playingNow = phase === "playing" || (phase === "idle" && Boolean(hero && runningGames.has(hero._id)));

  return (
    <div ref={stage} className={`hh ${phase !== "idle" ? "busy" : ""} ${spot.compact ? "compact" : ""} ${opening ? "opening" : ""}`} onPointerMove={onPointerMove}>
      {canLaunchGames() && <FindGamesDialog isOpen={findOpen} onClose={() => setFindOpen(false)} />}
      {layers.urls.map((url, i) => (
        <div key={i} className={`hh-banner ${i === layers.front && hero ? "on" : ""}`} style={url ? { backgroundImage: cssUrl(url) } : undefined} />
      ))}
      <div className="hh-scrim" />

      {hero && size.w > 0 && (
        <>
          <div className="hh-podium" style={spot.podium} />
          <div className="hh-ring" style={spot.ring} />
          {others.map((g, k) => (
            <button
              key={g._id}
              type="button"
              className="hh-case"
              aria-label={g.title}
              style={{ ...(phase === "idle" ? spot.sides[k] : spot.gathered), backgroundImage: cssUrl(art(g)), "--edge": rankOf(g, minutes[g._id] ?? 0)[1] } as CSSProperties}
              onClick={(e) => {
                dealFrom.current = e.currentTarget.getBoundingClientRect();
                setHeroId(g._id);
                setFlippedId(null);
              }}
            >
              <span>{g.title}</span>
            </button>
          ))}
          <div
            ref={fx}
            className="hh-fx"
            style={{ left: spot.card.left, top: spot.card.top, width: spot.card.w, height: spot.card.h, visibility: caseShown ? "hidden" : "visible", "--edge": rankColor } as CSSProperties}
          >
            <div ref={tilt} className="hh-tilt">
              <button type="button" className={`hh-flip ${flipped ? "back" : ""}`} aria-label={`Flip ${hero.title} card`} aria-pressed={flipped} onClick={() => phase === "idle" && setFlippedId(flipped ? null : hero._id)}>
                <span className="hh-face">
                  <span className="hh-inner" style={{ backgroundImage: cssUrl(art(hero)) }}>
                    <span className="hh-foil" />
                    <span className="hh-plate">
                      <span><b>{hoursText(played)}</b>played</span>
                      <span><b>{rating}</b>your rating</span>
                      <span><b>{platformOf(hero)}</b>platform</span>
                    </span>
                  </span>
                  <span className="hh-badge">{rankName}</span>
                </span>
                <span className="hh-face hh-rear" aria-hidden={!flipped}>
                  <span className="hh-inner">
                    <span className="hh-name">{hero.title}</span>
                    <span><small>Last played</small>{lastPlayed[hero._id] ? new Date(lastPlayed[hero._id]).toLocaleDateString() : "-"}</span>
                    <span><small>Your note</small><span className="hh-note">{(note?.id === hero._id && note.text) || "No notes yet."}</span></span>
                    <span className="hh-two">
                      <span><small>Status</small>{STATUS_LABEL[hero.progressStatus] || "Not set"}</span>
                      <span><small>Your rating</small>{rating}</span>
                      <span><small>Time played</small>{hoursText(played)}</span>
                      <span><small>Time to finish</small>{hero.playtime ? `${hero.playtime} h` : "-"}</span>
                    </span>
                    <span style={{ marginTop: "auto" }}>
                      <small>Next rank</small>{nextRank}
                      <span className="hh-meter"><i style={{ width: `${meter}%` }} /></span>
                    </span>
                  </span>
                </span>
              </button>
            </div>
          </div>
        </>
      )}

      <canvas ref={canvas} className="hh-gl" aria-hidden="true" style={hero ? undefined : { visibility: "hidden" }} />

      {loading && !games.length && (
        <div className="hh-skel" aria-busy="true" aria-label="Your library">
          <div className="hh-skel-row">
            {["side", "side", "main", "side", "side"].map((kind, i) => (
              <Skeleton key={i} className={`hh-skel-case ${kind}`} />
            ))}
          </div>
          <div className="hh-skel-info">
            <Skeleton h="12px" w="130px" />
            <Skeleton mt={4} h="46px" w="100%" />
            <Skeleton mt={6} h="40px" w="220px" />
          </div>
        </div>
      )}

      {!loading && !games.length && (
        <Flex position="absolute" inset={0} align="center" justify="center" direction="column" gap={3} textAlign="center" px={6} zIndex={60}>
          <Heading as="h1" size="lg">Your library is empty</Heading>
          <Text color="var(--mute)">Add a game, or connect Steam or Epic in Settings.</Text>
          <Button bg={RED} color="white" _hover={{ bg: "#f04540" }} onClick={() => navigate("/library")}>
            Add games
          </Button>
        </Flex>
      )}

      {!loading && games.length > 0 && !hero && (
        <Flex position="absolute" inset={0} align="center" justify="center" direction="column" gap={5} px={6} zIndex={60}>
          <Box textAlign="center">
            <Heading as="h1" size="lg">Nothing playing right now</Heading>
            <Text mt={1} color="var(--mute)">Games you are playing that are installed on this PC show up here. Your library:</Text>
          </Box>
          <Flex as="ul" listStyleType="none" direction="column" gap={2} w="full" maxW="460px">
            {games
              .filter((g) => g.progressStatus !== "completed" && g.progressStatus !== "dropped")
              .sort((x, y) => STATUS_ORDER.indexOf(x.progressStatus) - STATUS_ORDER.indexOf(y.progressStatus) || byRecent(x, y))
              .slice(0, 5)
              .map((g) => (
                <li key={g._id}>
                  <Flex
                    as="button"
                    type="button"
                    w="full"
                    align="center"
                    gap={3}
                    p={2}
                    borderRadius="md"
                    textAlign="left"
                    color="white"
                    bg="whiteAlpha.100"
                    _hover={{ bg: "whiteAlpha.200" }}
                    onClick={() => navigate(`/library/game/${g.igdbId ?? g._id}`)}
                  >
                    <Box as="img" src={art(g)} alt="" w="40px" h="56px" objectFit="cover" borderRadius="sm" flexShrink={0} bg="whiteAlpha.200" />
                    <Box minW={0}>
                      <Text fontWeight={700} noOfLines={1}>{g.title}</Text>
                      <Text fontSize="sm" color="var(--mute)">{STATUS_LABEL[g.progressStatus] || "No status"}</Text>
                    </Box>
                  </Flex>
                </li>
              ))}
          </Flex>
          <HStack spacing={3}>
            <Button bg={RED} color="white" _hover={{ bg: "#f04540" }} onClick={() => navigate("/library")}>
              Open library
            </Button>
            {canLaunchGames() && (
              <Button
                variant="outline"
                color="white"
                borderColor="var(--line)"
                _hover={{ bg: "whiteAlpha.200" }}
                isLoading={scanning}
                onClick={async () => {
                  setScanning(true);
                  try {
                    await refreshInstallations();
                    await fetchLibrary();
                  } finally {
                    setScanning(false);
                  }
                  if (window.electronAPI?.pcScanRun) setFindOpen(true);
                }}
              >
                Scan PC games
              </Button>
            )}
          </HStack>
        </Flex>
      )}

      {hero && (
        <Box className="hh-info">
          <Text fontSize="11px" fontWeight={700} letterSpacing="0.14em" textTransform="uppercase" color="var(--mute)">
            {kicker}
          </Text>
          <Heading as="h1" mt={2} fontWeight={800} lineHeight={0.95} letterSpacing="-0.04em" fontSize="clamp(30px, 3.4vw, 60px)" noOfLines={3}>
            {hero.title}
          </Heading>
          <HStack mt={6} spacing={3}>
            {canLaunchGames() && (
              <Button
                bg={RED}
                color="white"
                _hover={{ bg: "#f04540" }}
                _active={{ bg: "#b8231f" }}
                isDisabled={moving || playingNow}
                _disabled={playingNow ? { opacity: 1, cursor: "default" } : { opacity: 0.4, cursor: "default" }}
                onClick={(e) => {
                  e.stopPropagation();
                  void resume();
                }}
              >
                {playingNow ? "Playing" : "Resume"}
              </Button>
            )}
            <Button variant="outline" borderColor="var(--line)" color="white" _hover={{ bg: "whiteAlpha.200" }} onClick={() => void openDetails(hero)}>
              Game details
            </Button>
          </HStack>
        </Box>
      )}
    </div>
  );
}
