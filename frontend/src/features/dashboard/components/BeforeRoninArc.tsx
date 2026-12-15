import { Box, Button, Flex, Text, useColorModeValue, VStack } from "@chakra-ui/react";
import { useState, type ReactNode } from "react";
import type { DashboardGameSummary, DashboardOverview } from "../types/dashboard";

const SHOWN = 5;

/** Hours with no date: a store's counter, or hours typed in without one. */
export default function BeforeRoninArc({
  undated,
  formatMinutes,
  renderRow,
}: {
  undated: DashboardOverview["playtime"]["undated"];
  formatMinutes: (minutes: number) => string;
  renderRow: (game: DashboardGameSummary, minutes: number) => ReactNode;
}) {
  const mutedText = useColorModeValue("gray.600", "gray.400");
  const divider = useColorModeValue("gray.200", "whiteAlpha.200");
  const [all, setAll] = useState(false);
  if (undated.length === 0) return null;

  const minutes = undated.reduce((sum, g) => sum + g.minutes, 0);
  const shown = all ? undated : undated.slice(0, SHOWN);

  return (
    <Box mt={5} pt={4} borderTopWidth="1px" borderColor={divider}>
      <Flex justify="space-between" align="baseline" mb={1}>
        <Text fontSize="sm" fontWeight="semibold">
          Before RoninArc · {formatMinutes(minutes)}
        </Text>
      </Flex>
      <Text fontSize="xs" color={mutedText} mb={2}>
        Hours with no date. Open a game and use “When did you play it?” to put them on a day, month or year.
      </Text>
      <VStack as="ul" aria-label="Played before RoninArc" align="stretch" spacing={1} listStyleType="none">
        {shown.map(({ game, minutes: m }) => (
          <Box as="li" key={game._id}>
            {renderRow(game, m)}
          </Box>
        ))}
      </VStack>
      {undated.length > SHOWN && (
        <Button variant="link" size="xs" colorScheme="gray" mt={2} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all ${undated.length}`}
        </Button>
      )}
    </Box>
  );
}
