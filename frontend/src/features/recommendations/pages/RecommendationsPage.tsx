import Crumbs from "../../../shared/components/Crumbs";
import {
  Alert,
  AlertDescription,
  AlertIcon,
  Box,
  Button,
  Heading,
  SimpleGrid,
  Skeleton,
  Text,
  VStack,
  useColorModeValue,
} from "@chakra-ui/react";
import { useNavigate } from "../../../shared/runtime/router";

import RecommendationCard from "../components/RecommendationCard";
import { useRecommendations } from "../hooks/useRecommendations";
import type { Recommendation } from "../types/recommendation";

/** Cards in each section, and how many more are fetched to take the place of a dismissed one. */
const SHOWN = 6;
const SPARE = 6;

function Section({
  title,
  items,
  loading,
  empty,
  actions,
}: {
  title: string;
  items: Recommendation[];
  loading: boolean;
  empty: string;
  actions: Pick<React.ComponentProps<typeof RecommendationCard>, "onAddToLibrary" | "onDismiss" | "onStartPlaying">;
}) {
  const muted = useColorModeValue("gray.600", "gray.400");
  return (
    <Box as="section" aria-label={title}>
      <Heading size="md" mb={4}>
        {title}
      </Heading>
      {loading ? (
        <SimpleGrid columns={{ base: 1, sm: 2, lg: 3 }} spacing={5} aria-busy="true" aria-label="Finding picks for you">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} h="320px" borderRadius="xl" />
          ))}
        </SimpleGrid>
      ) : items.length === 0 ? (
        <Box borderWidth="1px" borderStyle="dashed" borderRadius="xl" p={8} textAlign="center">
          <Text color={muted}>{empty}</Text>
        </Box>
      ) : (
        <SimpleGrid columns={{ base: 1, sm: 2, lg: 3 }} spacing={5}>
          {items.map((rec) => (
            <RecommendationCard key={`${rec.source}-${rec.gameId ?? rec.igdbId}`} rec={rec} {...actions} />
          ))}
        </SimpleGrid>
      )}
    </Box>
  );
}

export default function RecommendationsPage() {
  const navigate = useNavigate();
  const { data, loading, error, dismiss, addToLibrary, startPlaying } = useRecommendations({ limit: SHOWN + SPARE });
  const actions = { onAddToLibrary: addToLibrary, onDismiss: dismiss, onStartPlaying: startPlaying };

  return (
    <Box maxW="1400px" mx="auto" px={6} pt={8} pb={24}>
      <Crumbs items={[{ label: "Library", to: "/library" }, { label: "For you" }]} />
      <Heading size="lg" mb={6}>
        For You
      </Heading>

      {error && (
        <Alert status="error" borderRadius="md" mb={6}>
          <AlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <VStack align="stretch" spacing={12}>
        <Section
          title="Play next"
          items={data?.backlog.slice(0, SHOWN) ?? []}
          loading={loading && !data}
          empty="Nothing to suggest from your library."
          actions={actions}
        />

        <Box>
          {data?.discoverError && (
            <Alert status="warning" borderRadius="md" mb={4}>
              <AlertIcon />
              <AlertDescription>{data.discoverError}</AlertDescription>
            </Alert>
          )}
          <Section
            title="Discover"
            items={data?.discover.slice(0, SHOWN) ?? []}
            loading={loading && !data}
            empty="No new games to suggest."
            actions={actions}
          />
        </Box>

        {!loading && data && data.backlog.length === 0 && data.discover.length === 0 && (
          <Button alignSelf="center" colorScheme="purple" variant="outline" onClick={() => navigate("/library")}>
            Back to your library
          </Button>
        )}
      </VStack>
    </Box>
  );
}
