import { useState } from "react";
import {
  Box,
  Flex,
  Image,
  Text,
  VStack,
  useColorModeValue,
  Badge,
  Button,
} from "@chakra-ui/react";

import type { GameSearchResult, Game } from "../types/library";
import { useNavigate } from "../../../shared/runtime/router";
import { PLACEHOLDER_IMAGE } from "../../../shared/utils/placeholderImage";
import { FiArrowRight } from "react-icons/fi";

interface Props {
  ownedResults: Game[];
  discoverResults: GameSearchResult[];
  onViewAll: () => void;
  /** One-click add from the suggestions, without opening the game or the full results. */
  onAdd?: (game: GameSearchResult) => Promise<void> | void;
  /** Set where the list floats over the page, so it scrolls instead of running off the window. */
  maxH?: string;
}

export default function GameSearchDropdown({ ownedResults, discoverResults, onViewAll, onAdd, maxH }: Props) {
  const [adding, setAdding] = useState<number | null>(null);
  const bg = useColorModeValue("white", "gray.800");
  const border = useColorModeValue("gray.200", "gray.700");
  const hoverBg = useColorModeValue("gray.50", "whiteAlpha.100");
  const sectionHeaderBg = useColorModeValue("gray.50", "gray.900");
  const linkColor = useColorModeValue("purple.600", "purple.300");
  const navigate = useNavigate();

  return (
    <Box
      mt={2}
      borderWidth="1px"
      borderColor={border}
      borderRadius="lg"
      bg={bg}
      overflowX="hidden"
      overflowY="auto"
      overscrollBehavior="contain"
      maxH={maxH}
      role="group"
      aria-label="Search suggestions"
      shadow="lg"
    >
      <VStack spacing={0} align="stretch">
        {/* Section 1: In Your library */}
        {ownedResults.length > 0 && (
          <Box px={4} py={2} bg={sectionHeaderBg}>
            <Text fontSize="xs" fontWeight="bold" color="purple.400" letterSpacing="wider">
              In your library
            </Text>
          </Box>
        )}
        {ownedResults.slice(0, 3).map((game) => (
          <Flex
            key={game._id}
            px={4}
            py={3}
            gap={3}
            align="center"
            cursor="pointer"
            onClick={() => navigate(`/library/game/${game._id}`)}
            _hover={{
              bg: hoverBg,
            }}
          >
            <Image fallbackSrc={PLACEHOLDER_IMAGE}
              src={game.imageURL ?? PLACEHOLDER_IMAGE}
              alt={game.title}
              boxSize="60px"
              objectFit="cover"
              borderRadius="md"
            />

            <Box flex={1}>
              <Flex align="center" gap={2}>
                <Text fontWeight="semibold" noOfLines={1}>{game.title}</Text>
                <Badge colorScheme="purple" fontSize="0.7em" borderRadius="md" px={1.5}>
                  {game.provider === "steam" ? "STEAM" : game.provider === "epic" ? "EPIC" : "OWNED"}
                </Badge>
              </Flex>
              <Text fontSize="xs" color="ink.mute" mt={0.5}>
                {game.developer || ""}
              </Text>
            </Box>
          </Flex>
        ))}

        {/* Section 2: Discover Games */}
        {discoverResults.length > 0 && (
          <Box
            px={4}
            py={2}
            bg={sectionHeaderBg}
            borderTopWidth={ownedResults.length > 0 ? "1px" : "0px"}
            borderColor={border}
          >
            <Text fontSize="xs" fontWeight="bold" color="gray.400" letterSpacing="wider">
              Discover games
            </Text>
          </Box>
        )}
        {discoverResults.slice(0, 5).map((game) => (
          <Flex
            key={game.id}
            px={4}
            py={3}
            gap={3}
            align="center"
            cursor="pointer"
            onClick={() => navigate(`/library/game/${game.id}`)}
            _hover={{
              bg: hoverBg,
            }}
          >
            <Image fallbackSrc={PLACEHOLDER_IMAGE}
              src={game.imageURL ?? PLACEHOLDER_IMAGE}
              alt={game.name}
              boxSize="60px"
              objectFit="cover"
              borderRadius="md"
            />

            <Box flex="1" minW={0}>
              <Text fontWeight="semibold" noOfLines={1}>{game.name}</Text>
              <Text fontSize="sm" color="ink.mute" mt={0.5}>
                {game.released ? `${new Date(game.released).getFullYear()} • ` : ""}
                {game.genres.slice(0, 2).join(", ") || "Unknown Genre"}
              </Text>
            </Box>
            {onAdd && (
              <Button
                size="sm"
                colorScheme="purple"
                variant="outline"
                flexShrink={0}
                aria-label={`Add ${game.name} to your library`}
                isLoading={adding === game.id}
                onClick={async (e) => {
                  e.stopPropagation();
                  setAdding(game.id);
                  try {
                    await onAdd(game);
                  } finally {
                    setAdding(null);
                  }
                }}
              >
                + Add
              </Button>
            )}
          </Flex>
        ))}

        {/* View all button */}
        <Box borderTopWidth="1px" borderColor={border}>
          <Button
            variant="ghost"
            w="100%"
            justifyContent="flex-start"
            px={4}
            py={6}
            borderRadius={0}
            color={linkColor}
            rightIcon={<FiArrowRight />}
            _hover={{ bg: hoverBg }}
            onClick={onViewAll}
          >
            View all results
          </Button>
        </Box>
      </VStack>
    </Box>
  );
}
