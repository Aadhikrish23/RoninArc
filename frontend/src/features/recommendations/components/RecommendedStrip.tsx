import { Box, Button, Flex, Heading, SimpleGrid, Skeleton, Text, useColorModeValue } from "@chakra-ui/react";
import { useNavigate } from "../../../shared/runtime/router";

import RecommendationCard from "./RecommendationCard";
import { useRecommendations } from "../hooks/useRecommendations";
import { useLibrary } from "../../library/hooks/useLibrary";

const COLUMNS = { base: 1, sm: 2, lg: 4 };

/** Compact "Recommended for you" row for the library home page. */
export default function RecommendedStrip() {
  const navigate = useNavigate();
  const muted = useColorModeValue("gray.600", "gray.400");
  // Fetch a few spare picks so "Not interested" leaves a full row.
  const { data, loading, dismiss, addToLibrary, startPlaying } = useRecommendations({ limit: 8 });

  // New games only: your own games are already in the sections above (and on For You's "Play next").
  // A game added a moment ago (from search) drops out before the next refresh.
  const { games } = useLibrary();
  const owned = new Set(games.map((g) => g.igdbId).filter(Boolean));
  const picks = (data?.discover ?? []).filter((r) => !r.igdbId || !owned.has(r.igdbId)).slice(0, 4);

  return (
    <Box as="section" aria-label="Recommended for you">
      <Flex justify="space-between" align="center" mb={4}>
        <Heading size="md">Recommended for you</Heading>
        <Button size="sm" variant="ghost" colorScheme="purple" onClick={() => navigate("/recommendations")}>
          See all
        </Button>
      </Flex>
      {loading && !data ? (
        // Holds the row's place, so it doesn't appear out of nowhere.
        <SimpleGrid columns={COLUMNS} spacing={5} aria-busy="true" aria-label="Finding picks for you">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} h="320px" borderRadius="xl" />
          ))}
        </SimpleGrid>
      ) : picks.length === 0 ? (
        <Box borderWidth="1px" borderStyle="dashed" borderRadius="xl" p={8} textAlign="center">
          <Text color={muted}>Nothing to suggest yet.</Text>
        </Box>
      ) : (
        <SimpleGrid columns={COLUMNS} spacing={5}>
          {picks.map((rec) => (
            <RecommendationCard
              key={`${rec.source}-${rec.gameId ?? rec.igdbId}`}
              rec={rec}
              onAddToLibrary={addToLibrary}
              onDismiss={dismiss}
              onStartPlaying={startPlaying}
            />
          ))}
        </SimpleGrid>
      )}
    </Box>
  );
}
