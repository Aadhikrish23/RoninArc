import { Box, Flex, HStack, IconButton, Text, useColorModeValue, VStack } from "@chakra-ui/react";
import { useState, type ReactNode } from "react";
import { FiChevronLeft, FiChevronRight } from "react-icons/fi";
import type { DashboardGameSummary, DashboardOverview } from "../types/dashboard";

type Played = { game: DashboardGameSummary; minutes: number };

/** The date `days` before `date` (both YYYY-MM-DD). UTC, so a clock change can't skip a day. */
const before = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

const format = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, options);

const total = (games: Played[]) => games.reduce((sum, g) => sum + g.minutes, 0);

/** Seven days at a time: pick a week, then a day, to see what was played. */
export default function PlaytimeWeek({
  playtime,
  formatMinutes,
  renderRow,
}: {
  playtime: DashboardOverview["playtime"];
  formatMinutes: (minutes: number) => string;
  renderRow: (game: DashboardGameSummary, minutes: number) => ReactNode;
}) {
  const mutedText = useColorModeValue("gray.600", "gray.400");
  const barBg = useColorModeValue("gray.100", "gray.700");
  const [weeksBack, setWeeksBack] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);

  const today = playtime.daily[playtime.daily.length - 1].date;
  const byDate = new Map(playtime.history.map((d) => [d.date, d.games]));
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = before(today, weeksBack * 7 + 6 - i);
    const games = byDate.get(date) ?? [];
    return { date, games, minutes: total(games) };
  });
  const max = Math.max(...days.map((d) => d.minutes), 1);
  const hasEarlier = playtime.history.some((d) => d.date < days[0].date);

  const week = new Map<string, Played>();
  for (const day of days) {
    for (const { game, minutes } of day.games) {
      week.set(game._id, { game, minutes: (week.get(game._id)?.minutes ?? 0) + minutes });
    }
  }
  const day = days.find((d) => d.date === picked);
  const shown = day ? day.games : [...week.values()].sort((a, b) => b.minutes - a.minutes);

  const dayName = (date: string) => format(date, { weekday: "long", month: "short", day: "numeric" });
  const range = weeksBack === 0 ? "Last 7 days" : `${format(days[0].date, { month: "short", day: "numeric" })} – ${format(days[6].date, { month: "short", day: "numeric" })}`;

  const go = (step: number) => {
    setWeeksBack((w) => w + step);
    setPicked(null);
  };

  return (
    <Box>
      <Flex align="center" justify="space-between" mb={2}>
        <IconButton size="sm" variant="ghost" aria-label="Previous week" icon={<FiChevronLeft />} isDisabled={!hasEarlier} onClick={() => go(1)} />
        <Text fontSize="sm" fontWeight="semibold">
          {range} · {formatMinutes(total([...week.values()]))}
        </Text>
        <IconButton size="sm" variant="ghost" aria-label="Next week" icon={<FiChevronRight />} isDisabled={weeksBack === 0} onClick={() => go(-1)} />
      </Flex>

      <HStack align="stretch" spacing={2} mb={4}>
        {days.map((d) => (
          <Box
            key={d.date}
            as="button"
            type="button"
            flex="1"
            aria-label={`${dayName(d.date)}: ${formatMinutes(d.minutes)}`}
            aria-pressed={d.date === picked}
            title={`${dayName(d.date)}: ${formatMinutes(d.minutes)}`}
            onClick={() => setPicked(d.date === picked ? null : d.date)}
            borderRadius="md"
            _focusVisible={{ outline: "2px solid", outlineColor: "purple.400", outlineOffset: "2px" }}
          >
            <Flex h="80px" align="flex-end" bg={barBg} borderRadius="sm" borderWidth="2px" borderColor={d.date === picked ? "purple.400" : "transparent"}>
              <Box w="100%" h={`${Math.max((d.minutes / max) * 100, d.minutes > 0 ? 6 : 0)}%`} bg="purple.400" borderRadius="sm" />
            </Flex>
            <Text mt={1} fontSize="xs" color={d.date === picked ? undefined : mutedText} fontWeight={d.date === picked ? "bold" : "normal"}>
              {format(d.date, { weekday: "short" })}
            </Text>
            <Text fontSize="xs" color={mutedText}>
              {format(d.date, { day: "numeric" })}
            </Text>
          </Box>
        ))}
      </HStack>

      <Text fontSize="sm" fontWeight="semibold" color={mutedText} mb={2}>
        {day ? `${dayName(day.date)} · ${formatMinutes(day.minutes)}` : "Most played"}
      </Text>
      {shown.length === 0 ? (
        <Text fontSize="sm" color={mutedText}>
          Nothing played.
        </Text>
      ) : (
        <VStack as="ul" aria-label="Played" align="stretch" spacing={1} listStyleType="none">
          {shown.map(({ game, minutes }) => (
            <Box as="li" key={game._id}>
              {renderRow(game, minutes)}
            </Box>
          ))}
        </VStack>
      )}
    </Box>
  );
}
