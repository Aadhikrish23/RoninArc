import { useEffect, useRef, useState } from "react";
import {
  Badge,
  Box,
  Button,
  Checkbox,
  Flex,
  HStack,
  IconButton,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Text,
  VStack,
  useToast,
} from "@chakra-ui/react";
import { FiX } from "react-icons/fi";
import { useLibrary } from "../hooks/useLibrary";
import libraryApi from "../api/libraryApi";
import type { Game } from "../types/library";
import { placeCandidate, type Found } from "../utils/scanMatch";
import { getErrorMessage } from "../../../shared/utils/error";
import { useProvider } from "../../providers/context/ProviderContext";

type StoreLine = { name: string; text: string; tone: "work" | "ok" | "warn" };

/** Finds games in the game folders you point at: ones to add, and ones you have that don't know where they are. */
export default function FindGamesDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { games, fetchLibrary, updateGame } = useLibrary();
  const toast = useToast();
  const api = window.electronAPI;
  const [folders, setFolders] = useState<string[]>([]);
  const [found, setFound] = useState<Found[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState(false);
  const steam = useProvider("steam");
  const epic = useProvider("epic");
  // Always the latest, read when the dialog opens.
  const stores = useRef({ steam, epic });
  stores.current = { steam, epic };
  const [storeLines, setStoreLines] = useState<StoreLine[]>([]);
  const [foldersRead, setFoldersRead] = useState(false);
  const syncing = useRef(false);

  // Opening the popup also syncs the connected Steam and Epic accounts, in the background: nothing here waits for it,
  // and it carries on if the popup is closed. Opened again while it runs, the same lines are shown, not a second sync.
  useEffect(() => {
    if (!isOpen || syncing.current) return;
    syncing.current = true;
    setStoreLines([]);
    void (async () => {
      const { steam: st, epic: ep } = stores.current;
      const lines: StoreLine[] = [];
      const show = () => setStoreLines(lines.map((l) => ({ ...l })));
      try {
        try {
          await st.refreshInstallations();
        } catch {
          /* the accounts are still synced below */
        }
        for (const [name, p] of [["Steam", st], ["Epic", ep]] as const) {
          const line: StoreLine = { name, text: "Not connected. Connect it in Settings to bring its games in.", tone: "warn" };
          lines.push(line);
          if (!p.provider.connected) {
            show();
            continue;
          }
          Object.assign(line, { text: "Syncing your games...", tone: "work" });
          show();
          try {
            await p.resync();
            Object.assign(line, { text: "Synced.", tone: "ok" });
          } catch (error) {
            Object.assign(line, { text: `Couldn't sync: ${getErrorMessage(error)}`, tone: "warn" });
          }
          show();
        }
        await fetchLibrary(true);
      } finally {
        syncing.current = false;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // The folders chosen before, read each time the dialog opens. With folders already chosen, the scan starts at once.
  useEffect(() => {
    if (!isOpen) return;
    let live = true;
    setFoldersRead(false);
    void api?.pcScanFolders?.().then((list) => {
      if (!live) return;
      setFolders(list);
      setFoldersRead(true);
    });
    return () => {
      live = false;
    };
  }, [isOpen, api]);

  const close = () => {
    setFoldersRead(false);
    setFound(null);
    setPicked(new Set());
    onClose();
  };

  const addFolder = async () => {
    const next = await api?.pcScanAddFolder?.();
    if (next) setFolders(next);
  };
  const removeFolder = async (folder: string) => setFolders((await api?.pcScanRemoveFolder?.(folder)) ?? folders);

  // With folders already chosen, the scan starts by itself.
  useEffect(() => {
    if (isOpen && foldersRead && folders.length > 0) void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, foldersRead]);

  const scan = async () => {
    if (!api?.pcScanRun || scanning) return;
    setScanning(true);
    try {
      // Read afresh: the popup can be opened before any page has loaded the library.
      const [library] = await Promise.all([libraryApi.getUserLibrary(), fetchLibrary(true)]);
      const candidates = (await api.pcScanRun()).filter((c) => placeCandidate({ ...c, match: null }, library).kind !== "known");
      // Only the names of folders inside the ones you picked are looked up in the game database.
      const matches = candidates.length ? await libraryApi.matchTitles(candidates.map((c) => c.title).slice(0, 60)) : [];
      const byTitle = new Map(matches.map((m) => [m.title, m.match]));
      const list = candidates.map((c) => ({ ...c, match: byTitle.get(c.title) ?? null }));
      setFound(list);
      setPicked(new Set(list.map((c) => c.folder)));
    } catch (error) {
      toast({ title: "Couldn't scan this PC", description: getErrorMessage(error), status: "error" });
    } finally {
      setScanning(false);
    }
  };

  // Worked out from the library as it is now: a store sync may bring games in after the scan.
  const placed = (found ?? []).map((c) => ({ c, at: placeCandidate(c, games) }));
  const fresh = placed.filter((p) => p.at.kind === "new").map((p) => p.c);
  const owned = placed.flatMap((p) => (p.at.kind === "locate" || p.at.kind === "unsure" ? [{ c: p.c, at: p.at }] : []));
  const chosen = fresh.filter((c) => picked.has(c.folder));

  const setLocation = async (game: Game, exePath: string) => {
    try {
      await updateGame(game._id, { exePath });
      toast({ title: `Location set for ${game.title}`, status: "success" });
    } catch (error) {
      toast({ title: "Couldn't set the location", description: getErrorMessage(error), status: "error" });
    }
  };

  const addPicked = async () => {
    if (adding) return;
    setAdding(true);
    let added = 0;
    for (const c of chosen) {
      try {
        await libraryApi.addGame({
          ...(c.match ? { igdbId: c.match.igdbId } : { custom: true }),
          title: c.match?.name ?? c.title,
          description: "",
          imageURL: c.match?.imageURL ?? "",
          exePath: c.exePath,
          tags: [],
          progressStatus: "none",
        });
        added += 1;
      } catch {
        /* already in the library, or refused: the rest still go in */
      }
    }
    await fetchLibrary(true);
    setAdding(false);
    toast({ title: added ? `Added ${added} ${added === 1 ? "game" : "games"}` : "Nothing was added", status: added ? "success" : "info" });
    if (owned.length === 0) close();
  };

  const toggle = (folder: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });

  return (
    <Modal isOpen={isOpen} onClose={close} isCentered size="xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent borderRadius="xl" mx={4}>
        <ModalHeader>Find games on this PC</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Text fontSize="sm" color="ink.mute" mb={3}>
            For games that aren't from Steam or Epic. RoninArc looks only at the names of the folders inside the ones you add below, and at the game programs in them. Nothing is opened or changed. Folder names are checked against the game database to find the cover.
          </Text>

          <Text fontSize="sm" fontWeight="semibold" mb={1}>
            Your game stores
          </Text>
          <VStack as="ul" aria-label="Game stores" align="stretch" spacing={1} mb={4} listStyleType="none">
            {storeLines.length === 0 && (
              <Text as="li" fontSize="sm" color="ink.mute">Checking what is installed...</Text>
            )}
            {storeLines.map((l) => (
              <Flex as="li" key={l.name} fontSize="sm" gap={2} align="center">
                <Text fontWeight="semibold">{l.name}</Text>
                <Text color={l.tone === "warn" ? "orange.300" : "ink.mute"}>{l.text}</Text>
              </Flex>
            ))}
          </VStack>

          <Text fontSize="sm" fontWeight="semibold" mb={1}>
            Folders where you keep games
          </Text>
          {folders.length > 0 ? (
            <VStack align="stretch" spacing={1} mb={2}>
              {folders.map((f) => (
                <Flex key={f} align="center" justify="space-between" fontSize="sm" borderWidth="1px" borderRadius="md" px={2} py={1}>
                  <Text noOfLines={1} title={f}>
                    {f}
                  </Text>
                  <IconButton size="xs" variant="ghost" aria-label={`Stop looking in ${f}`} icon={<FiX />} onClick={() => void removeFolder(f)} />
                </Flex>
              ))}
            </VStack>
          ) : (
            <Text fontSize="sm" color="ink.mute" mb={2}>
              None yet. Add the folder your games are installed in, for example D:\Games.
            </Text>
          )}
          <Button size="sm" variant="outline" onClick={() => void addFolder()} mb={4}>
            Add a games folder
          </Button>

          {found && (
            <Box>
              {(fresh.length > 0 || owned.length === 0) && (
                <Text fontSize="sm" fontWeight="semibold" mb={2}>
                  {fresh.length === 0 ? "Nothing new found." : `Found ${fresh.length} not in your library`}
                </Text>
              )}
              {fresh.length > 0 && (
                <VStack as="ul" aria-label="Games found" align="stretch" spacing={1} mb={4} listStyleType="none">
                  {fresh.map((c) => (
                    <Box as="li" key={c.folder} borderWidth="1px" borderRadius="md" px={3} py={2}>
                      <Checkbox isChecked={picked.has(c.folder)} onChange={() => toggle(c.folder)}>
                        <Text fontSize="sm" fontWeight="semibold">
                          {c.match?.name ?? c.title}
                        </Text>
                      </Checkbox>
                      <HStack ml={6} spacing={2} wrap="wrap">
                        <Text fontSize="xs" color="ink.mute" noOfLines={1} title={c.folder}>
                          Installed: {c.exePath.split(/[\\/]/).pop()}
                        </Text>
                        {!c.match && <Badge fontSize="0.65rem">Not in the database: added as your own game</Badge>}
                      </HStack>
                    </Box>
                  ))}
                </VStack>
              )}
              {owned.length > 0 && (
                <>
                  <Text fontSize="sm" fontWeight="semibold" mb={2}>
                    In your library, with no location set
                  </Text>
                  <VStack as="ul" aria-label="Games without a location" align="stretch" spacing={1} listStyleType="none">
                    {owned.map(({ c, at }) => (
                      <Flex as="li" key={c.folder} borderWidth="1px" borderRadius="md" px={3} py={2} gap={3} align="center" justify="space-between">
                        <Box minW={0}>
                          <Text fontSize="sm" fontWeight="semibold">
                            {at.game.title}
                          </Text>
                          <Text fontSize="xs" color="ink.mute" title={c.exePath}>
                            {c.folder.split(/[\\/]/).pop()}: {c.exePath.split(/[\\/]/).pop()}
                          </Text>
                          {at.kind === "unsure" && (
                            <Text fontSize="xs" color="orange.300">
                              This folder may be a different version, so it wasn't attached. If it is the same game, set the location from its page.
                            </Text>
                          )}
                        </Box>
                        {at.kind === "locate" && (
                          <Button size="sm" variant="outline" flexShrink={0} onClick={() => void setLocation(at.game, c.exePath)}>
                            Set location
                          </Button>
                        )}
                      </Flex>
                    ))}
                  </VStack>
                </>
              )}
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button variant="ghost" onClick={close}>
            Close
          </Button>
          {fresh.length > 0 ? (
            <Button colorScheme="purple" isDisabled={chosen.length === 0} isLoading={adding} onClick={() => void addPicked()}>
              Add {chosen.length} to library
            </Button>
          ) : (
            <Button colorScheme="purple" isLoading={scanning} loadingText="Looking..." onClick={() => void scan()}>
              {found ? "Scan again" : "Scan this PC"}
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
