import {
  Box,
  Input,
  InputGroup,
  InputLeftElement,
  Icon,
  Spinner,
  useColorModeValue,
  InputRightElement,
  Text,
} from "@chakra-ui/react";

import { SearchIcon } from "@chakra-ui/icons";

import type { GameSearchResult, Game } from "../types/library";
import GameSearchDropdown from "./GameSearchDropdown";
import { useEffect, useRef, useState, type Ref } from "react";

interface GameSearchProps {
  searchText: string;
  onSearchChange: (value: string) => void;
  ownedResults: Game[];
  discoverResults: GameSearchResult[];
  loading: boolean;
  error: string | null;
  /** The text the results are for. */
  searchedText?: string;
  onAddGame: (game: GameSearchResult) => void;
  onSearchSubmit: () => void;
  /** Top-bar version: smaller, and the suggestions float over the page instead of pushing it down. */
  compact?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

export default function GameSearch({
  searchText,
  onSearchChange,
  ownedResults,
  discoverResults,
  loading,
  error,
  searchedText,
  onSearchSubmit,
  onAddGame,
  compact,
  inputRef,
}: GameSearchProps) {
  const cardBg = useColorModeValue("white", "gray.800");

  const subtleBorder = useColorModeValue("gray.200", "gray.700");
 
  // The server already ranks by title match (abbreviations, typos, subtitles); keep its order.
  const rankedDiscoverResults = discoverResults;

  // The suggestions close on Escape, a click elsewhere, or Enter (which opens the full results).
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setDropdownOpen(false);
    };
    // Escape closes it wherever focus is (not only while typing in the box).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDropdownOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <>
      <Box mb={compact ? 0 : 6} ref={wrapperRef} position="relative" w="100%">
        <InputGroup size={compact ? "md" : "lg"}>
          <InputLeftElement>
            <Icon as={SearchIcon} color="gray.400" />
          </InputLeftElement>

          <Input
            ref={inputRef}
            aria-label="Search games"
            placeholder="Search games..."
            value={searchText}
            onChange={(e) => {
              onSearchChange(e.target.value);
              setDropdownOpen(true);
            }}
            onFocus={() => setDropdownOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setDropdownOpen(false);
                onSearchSubmit();
              }
              if (e.key === "Escape") setDropdownOpen(false);
            }}
            borderRadius="xl"
            bg={cardBg}
            borderColor={subtleBorder}
          />
          <InputRightElement>
            {loading && <Spinner size="sm" />}
          </InputRightElement>
        </InputGroup>

        {/* Results are only shown for the text they belong to, never the previous search. */}
        {dropdownOpen && !error && searchText.trim() && searchedText === searchText.trim() && (ownedResults.length > 0 || discoverResults.length > 0) && (
          <Box position={compact ? "absolute" : "static"} top="100%" left={0} right={0} zIndex={30}>
          <GameSearchDropdown
            maxH={compact ? "calc(100dvh - 90px)" : undefined}
            ownedResults={ownedResults}
            discoverResults={rankedDiscoverResults}
            onAdd={onAddGame}
            onViewAll={() => {
              setDropdownOpen(false);
              onSearchSubmit();
            }}
          />
          </Box>
        )}

        {dropdownOpen && !error && searchText.trim().length >= 3 && searchedText !== searchText.trim() && (
          <Box position="absolute" top="100%" left={0} right={0} mt={2} p={4} zIndex={20} bg={cardBg}
            borderWidth="1px" borderColor={subtleBorder} borderRadius="xl" shadow="lg">
            <Text fontSize="sm" color="ink.mute">Searching…</Text>
          </Box>
        )}

        {dropdownOpen && !error && !loading && searchText.trim().length >= 3 && searchedText === searchText.trim() &&
          ownedResults.length === 0 && discoverResults.length === 0 && (
            <Box position="absolute" top="100%" left={0} right={0} mt={2} p={4} zIndex={20} bg={cardBg}
              borderWidth="1px" borderColor={subtleBorder} borderRadius="xl" shadow="lg">
              <Text fontSize="sm">No games found for "{searchText.trim()}".</Text>
              <Text fontSize="xs" color="ink.mute" mt={1}>Check the spelling, or try the game's full name.</Text>
            </Box>
          )}
      </Box>
    </>
  );
}
