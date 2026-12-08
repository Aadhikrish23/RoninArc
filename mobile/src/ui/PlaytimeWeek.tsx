import { useState } from "react";
import { Pressable, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { DashboardOverview } from "@/api/client";
import { formatMinutes } from "@/data/hooks";
import { Cover, Panel, T } from "@/ui/components";
import { radius, space, useColors } from "@/ui/theme";

type Playtime = DashboardOverview["playtime"];
type Played = NonNullable<Playtime["history"]>[number]["games"][number];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The date `days` before `date` (both YYYY-MM-DD). */
const before = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string) => DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const dayOfMonth = (date: string) => Number(date.slice(8));
const short = (date: string) => `${dayOfMonth(date)} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
const total = (games: Played[]) => games.reduce((sum, g) => sum + g.minutes, 0);

/** The desktop's playtime week: pick a week, then a day, to see what was played. */
export function PlaytimeWeek({ playtime, onOpen }: { playtime: Playtime; onOpen: (id: string) => void }) {
  const c = useColors();
  const [weeksBack, setWeeksBack] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);

  const history = playtime.history ?? [];
  const today = playtime.daily[playtime.daily.length - 1].date;
  const byDate = new Map(history.map((d) => [d.date, d.games]));
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = before(today, weeksBack * 7 + 6 - i);
    const games = byDate.get(date) ?? [];
    return { date, games, minutes: total(games) };
  });
  const max = Math.max(...days.map((d) => d.minutes), 1);
  const hasEarlier = history.some((d) => d.date < days[0].date);

  const week = new Map<string, Played>();
  for (const day of days) {
    for (const { game, minutes } of day.games) week.set(game._id, { game, minutes: (week.get(game._id)?.minutes ?? 0) + minutes });
  }
  const day = days.find((d) => d.date === picked);
  const shown = day ? day.games : [...week.values()].sort((a, b) => b.minutes - a.minutes);
  const range = weeksBack === 0 ? "Last 7 days" : `${short(days[0].date)} – ${short(days[6].date)}`;

  const arrow = (label: string, icon: "chevron-left" | "chevron-right", step: number, enabled: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      hitSlop={12}
      onPress={() => (setWeeksBack(weeksBack + step), setPicked(null))}
      style={{ opacity: enabled ? 1 : 0.3, padding: space.xs }}
    >
      <Feather name={icon} size={20} color={c.text} />
    </Pressable>
  );

  return (
    <Panel icon="calendar" title="By week">
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        {arrow("Previous week", "chevron-left", 1, hasEarlier)}
        <T size="sm" weight="600">
          {range} · {formatMinutes(total([...week.values()]))}
        </T>
        {arrow("Next week", "chevron-right", -1, weeksBack > 0)}
      </View>

      <View style={{ flexDirection: "row", gap: 6 }}>
        {days.map((d) => (
          <Pressable
            key={d.date}
            accessibilityRole="button"
            accessibilityLabel={`${weekday(d.date)} ${short(d.date)}: ${formatMinutes(d.minutes)}`}
            accessibilityState={{ selected: d.date === picked }}
            onPress={() => setPicked(d.date === picked ? null : d.date)}
            style={{ flex: 1, alignItems: "center", gap: 2 }}
          >
            <View style={{ width: "100%", height: 72, justifyContent: "flex-end", borderRadius: radius.sm, borderWidth: 2, borderColor: d.date === picked ? c.accent : "transparent", backgroundColor: c.cardAlt }}>
              <View style={{ height: `${Math.max((d.minutes / max) * 100, d.minutes > 0 ? 6 : 0)}%`, borderRadius: 4, backgroundColor: c.accentFill }} />
            </View>
            <T size="xs" tone={d.date === picked ? "text" : "muted"} weight={d.date === picked ? "700" : "400"}>
              {weekday(d.date)}
            </T>
            <T size="xs" tone="muted">
              {dayOfMonth(d.date)}
            </T>
          </Pressable>
        ))}
      </View>

      <T size="sm" weight="600" tone="muted">
        {day ? `${weekday(day.date)} ${short(day.date)} · ${formatMinutes(day.minutes)}` : "Most played"}
      </T>
      {shown.length === 0 ? (
        <T size="sm" tone="muted">
          Nothing played.
        </T>
      ) : (
        shown.map(({ game, minutes }) => (
          <Pressable key={game._id} accessibilityRole="button" accessibilityLabel={`${game.title}: ${formatMinutes(minutes)}`} onPress={() => onOpen(game._id)} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.md, opacity: pressed ? 0.7 : 1 })}>
            <Cover uri={game.imageURL} title={game.title} width={32} height={40} rounded={4} />
            <T size="sm" style={{ flex: 1 }} numberOfLines={1}>
              {game.title}
            </T>
            <T size="sm" weight="600">
              {formatMinutes(minutes)}
            </T>
          </Pressable>
        ))
      )}
    </Panel>
  );
}
