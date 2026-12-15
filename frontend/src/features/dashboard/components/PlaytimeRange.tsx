import { Box, Button, ButtonGroup, Flex, HStack, IconButton, Input, SimpleGrid, Text, useColorModeValue, VStack } from "@chakra-ui/react";
import { useMemo, useState, type ReactNode } from "react";
import { FiChevronLeft, FiChevronRight } from "react-icons/fi";
import type { DashboardGameSummary, DashboardOverview } from "../types/dashboard";

type Played = { game: DashboardGameSummary; minutes: number };
type View = "week" | "month" | "year";

const DAY = 86_400_000;
const EARLIEST = "1990-01-01";
// Dates are plain YYYY-MM-DD strings, handled in UTC so a clock change can never skip or repeat a day.
const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => iso(new Date(parse(date).getTime() + days * DAY));
const firstOfMonth = (date: string, months = 0) => {
  const d = parse(date);
  return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1)));
};
const lastOfMonth = (date: string) => addDays(firstOfMonth(date, 1), -1);
const firstOfYear = (date: string, years = 0) => `${parse(date).getUTCFullYear() + years}-01-01`;
const format = (date: string, options: Intl.DateTimeFormatOptions) => parse(date).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
const total = (games: Played[]) => games.reduce((sum, g) => sum + g.minutes, 0);

const VIEWS: { key: View; label: string }[] = [
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
  { key: "year", label: "Year" },
];

/** What was played, by week, month or year: step through time, or jump straight to a date. */
export default function PlaytimeRange({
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
  const emptyCell = useColorModeValue("gray.50", "whiteAlpha.50");

  const today = playtime.daily[playtime.daily.length - 1].date;
  // Earlier play can be typed in for any past year, so history is not the limit.
  const earliest = EARLIEST;
  const byDate = useMemo(() => new Map(playtime.history.map((d) => [d.date, d.games])), [playtime.history]);

  const [view, setView] = useState<View>("week");
  const [anchor, setAnchor] = useState(today);
  const [picked, setPicked] = useState<string | null>(null);

  const start = view === "week" ? addDays(anchor, -6) : view === "month" ? firstOfMonth(anchor) : firstOfYear(anchor);
  const end = view === "week" ? anchor : view === "month" ? lastOfMonth(anchor) : `${parse(anchor).getUTCFullYear()}-12-31`;
  const isLatest = end >= today;
  const hasEarlier = start > earliest;

  const dayGames = (date: string): Played[] => byDate.get(date) ?? [];
  const dayMinutes = (date: string) => total(dayGames(date));

  // Every day of the period that has something played.
  const playedDays = playtime.history.filter((d) => d.date >= start && d.date <= end);
  const periodGames = new Map<string, Played>();
  for (const day of playedDays) {
    for (const { game, minutes } of day.games) {
      periodGames.set(game._id, { game, minutes: (periodGames.get(game._id)?.minutes ?? 0) + minutes });
    }
  }
  // Time the user dated only to a month or year: counts for that period, sits on no day.
  const looseIn = playtime.loose.filter((l) =>
    view === "month" ? l.period === start.slice(0, 7) : view === "year" ? l.period.startsWith(start.slice(0, 4)) : false,
  );
  const looseMinutes = looseIn.reduce((sum, l) => sum + total(l.games), 0);
  const periodTotal = total([...periodGames.values()]) + looseMinutes;

  const pick = (date: string | null) => setPicked(date === picked ? null : date);
  const step = (direction: 1 | -1) => {
    setPicked(null);
    if (view === "week") setAnchor((a) => (direction > 0 ? (addDays(a, 7) > today ? today : addDays(a, 7)) : addDays(a, -7)));
    else if (view === "month") setAnchor((a) => firstOfMonth(a, direction));
    else setAnchor((a) => firstOfYear(a, direction));
  };
  const changeView = (next: View) => {
    setView(next);
    setPicked(null);
  };
  const jump = (date: string) => {
    if (!date) return;
    setAnchor(date > today ? today : date);
    // Only narrow to the day when something was played on it; otherwise show the whole period.
    setPicked(view === "year" || dayMinutes(date) === 0 ? null : date);
  };

  const label =
    view === "week"
      ? end === today
        ? "Last 7 days"
        : `${format(start, { month: "short", day: "numeric" })} – ${format(end, { month: "short", day: "numeric", year: "numeric" })}`
      : view === "month"
        ? format(start, { month: "long", year: "numeric" })
        : format(start, { year: "numeric" });

  // The year is only named for dates outside this year.
  const dayName = (date: string) =>
    format(date, { weekday: "long", month: "short", day: "numeric", ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
  const shown = picked ? dayGames(picked) : [...periodGames.values()].sort((a, b) => b.minutes - a.minutes);

  // Week: seven bars. Month: a calendar. Year: twelve bars.
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const monthDays = view === "month" ? Array.from({ length: parse(end).getUTCDate() }, (_, i) => addDays(start, i)) : [];
  const monthLead = view === "month" ? (parse(start).getUTCDay() + 6) % 7 : 0; // Monday first
  const months = Array.from({ length: 12 }, (_, i) => {
    const date = `${parse(start).getUTCFullYear()}-${String(i + 1).padStart(2, "0")}-01`;
    const minutes =
      playedDays.filter((d) => d.date.startsWith(date.slice(0, 7))).reduce((sum, d) => sum + total(d.games), 0) +
      total(playtime.loose.filter((l) => l.period === date.slice(0, 7)).flatMap((l) => l.games));
    return { date, minutes };
  });
  const maxDay = Math.max(...(view === "week" ? weekDays : monthDays).map(dayMinutes), 1);
  const maxMonth = Math.max(...months.map((m) => m.minutes), 1);

  const focusRing = { outline: "2px solid", outlineColor: "purple.400", outlineOffset: "2px" };

  return (
    <Box>
      <Flex align="center" justify="space-between" gap={2} wrap="wrap" mb={3}>
        <ButtonGroup size="xs" isAttached variant="outline" aria-label="Show playtime by">
          {VIEWS.map((v) => (
            <Button key={v.key} onClick={() => changeView(v.key)} aria-pressed={view === v.key} colorScheme={view === v.key ? "purple" : undefined} variant={view === v.key ? "solid" : "outline"}>
              {v.label}
            </Button>
          ))}
        </ButtonGroup>
        <Input
          type="date"
          size="xs"
          w="auto"
          aria-label="Go to date"
          min={earliest}
          max={today}
          value={picked ?? anchor}
          onChange={(e) => jump(e.target.value)}
          borderRadius="md"
        />
      </Flex>

      <Flex align="center" justify="space-between" mb={2}>
        <IconButton size="sm" variant="ghost" aria-label={`Previous ${view}`} icon={<FiChevronLeft />} isDisabled={!hasEarlier} onClick={() => step(-1)} />
        <Text fontSize="sm" fontWeight="semibold" textAlign="center">
          {label} · {formatMinutes(periodTotal)}
        </Text>
        <IconButton size="sm" variant="ghost" aria-label={`Next ${view}`} icon={<FiChevronRight />} isDisabled={isLatest} onClick={() => step(1)} />
      </Flex>

      {view === "week" && (
        <HStack align="stretch" spacing={2} mb={4}>
          {weekDays.map((date) => {
            const minutes = dayMinutes(date);
            return (
              <Box
                key={date}
                as="button"
                type="button"
                flex="1"
                aria-label={`${dayName(date)}: ${formatMinutes(minutes)}`}
                aria-pressed={date === picked}
                title={`${dayName(date)}: ${formatMinutes(minutes)}`}
                onClick={() => pick(date)}
                borderRadius="md"
                _focusVisible={focusRing}
              >
                <Flex h="80px" align="flex-end" bg={barBg} borderRadius="sm" borderWidth="2px" borderColor={date === picked ? "purple.400" : "transparent"}>
                  <Box w="100%" h={`${Math.max((minutes / maxDay) * 100, minutes > 0 ? 6 : 0)}%`} bg="purple.400" borderRadius="sm" />
                </Flex>
                <Text mt={1} fontSize="xs" color={date === picked ? undefined : mutedText} fontWeight={date === picked ? "bold" : "normal"}>
                  {format(date, { weekday: "short" })}
                </Text>
                <Text fontSize="xs" color={mutedText}>
                  {format(date, { day: "numeric" })}
                </Text>
              </Box>
            );
          })}
        </HStack>
      )}

      {view === "month" && (
        <Box mb={4}>
          <SimpleGrid columns={7} spacing={1} mb={1}>
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <Text key={d} fontSize="xs" color={mutedText} textAlign="center">
                {d}
              </Text>
            ))}
          </SimpleGrid>
          <SimpleGrid columns={7} spacing={1}>
            {Array.from({ length: monthLead }, (_, i) => (
              <Box key={`lead-${i}`} aria-hidden="true" />
            ))}
            {monthDays.map((date) => {
              const minutes = dayMinutes(date);
              const future = date > today;
              const level = minutes > 0 ? Math.max(0.25, minutes / maxDay) : 0;
              return (
                <Box
                  key={date}
                  as="button"
                  type="button"
                  disabled={future}
                  aria-label={`${dayName(date)}: ${formatMinutes(minutes)}`}
                  aria-pressed={date === picked}
                  title={`${dayName(date)}: ${formatMinutes(minutes)}`}
                  onClick={() => pick(date)}
                  h="34px"
                  borderRadius="sm"
                  borderWidth="2px"
                  borderColor={date === picked ? "purple.400" : "transparent"}
                  bg={minutes > 0 ? `rgba(159, 122, 234, ${level})` : emptyCell}
                  opacity={future ? 0.35 : 1}
                  fontSize="xs"
                  fontWeight={minutes > 0 ? "semibold" : "normal"}
                  color={minutes > 0 ? undefined : mutedText}
                  _focusVisible={focusRing}
                >
                  {parse(date).getUTCDate()}
                </Box>
              );
            })}
          </SimpleGrid>
        </Box>
      )}

      {view === "year" && (
        <HStack align="stretch" spacing={1} mb={4}>
          {months.map(({ date, minutes }) => (
            <Box
              key={date}
              as="button"
              type="button"
              flex="1"
              disabled={date > today}
              aria-label={`${format(date, { month: "long", year: "numeric" })}: ${formatMinutes(minutes)}`}
              title={`${format(date, { month: "long", year: "numeric" })}: ${formatMinutes(minutes)}`}
              onClick={() => {
                setAnchor(date);
                setView("month");
                setPicked(null);
              }}
              borderRadius="md"
              opacity={date > today ? 0.35 : 1}
              _focusVisible={focusRing}
            >
              <Flex h="80px" align="flex-end" bg={barBg} borderRadius="sm">
                <Box w="100%" h={`${Math.max((minutes / maxMonth) * 100, minutes > 0 ? 6 : 0)}%`} bg="purple.400" borderRadius="sm" />
              </Flex>
              <Text mt={1} fontSize="xs" color={mutedText}>
                {format(date, { month: "short" })}
              </Text>
            </Box>
          ))}
        </HStack>
      )}

      {!picked && looseIn.length > 0 && (
        <Box mb={3} aria-label="Dated only to the month or year">
          {looseIn.map((l) => (
            <Box key={l.period} mb={2}>
              <Text fontSize="sm" fontWeight="semibold" color={mutedText} mb={1}>
                {l.precision === "month"
                  ? view === "month"
                    ? "Sometime this month"
                    : `Sometime in ${format(`${l.period}-01`, { month: "long" })}`
                  : "Sometime this year"}{" "}
                · {formatMinutes(total(l.games))}
              </Text>
              <VStack as="ul" align="stretch" spacing={1} listStyleType="none">
                {l.games.map(({ game, minutes }) => (
                  <Box as="li" key={game._id}>
                    {renderRow(game, minutes)}
                  </Box>
                ))}
              </VStack>
            </Box>
          ))}
        </Box>
      )}
      {(shown.length > 0 || looseIn.length === 0 || picked) && (
        <Text fontSize="sm" fontWeight="semibold" color={mutedText} mb={2}>
          {picked ? `${dayName(picked)} · ${formatMinutes(dayMinutes(picked))}` : "Most played"}
        </Text>
      )}
      {shown.length === 0 && looseIn.length > 0 && !picked ? null : shown.length === 0 ? (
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
