import { test, expect } from "@playwright/test";
import { lastPlayedAt, statusFromHours, totalPlayedMinutes } from "../../../backend/src/modules/playSession/playTotal";

// Time from before RoninArc is added without counting anything twice.
const session = (day: string, durationMinutes: number) => ({ startedAt: new Date(`${day}T10:00:00Z`), durationMinutes });

test.describe("Total playtime", () => {
  test("typed-in hours are added to recorded sessions @positive", () => {
    expect(totalPlayedMinutes({ priorMinutes: 960 }, [session("2026-01-02", 30)])).toBe(990);
    expect(totalPlayedMinutes({}, [])).toBe(0);
  });

  test("Steam's counter already holds earlier sessions; only later ones are added @positive", () => {
    const game = { providers: { steam: { playtimeMinutes: 1000, playtimeSyncedAt: "2026-02-01T00:00:00Z" } } };
    expect(totalPlayedMinutes(game, [session("2026-01-15", 60), session("2026-02-03", 45)])).toBe(1045);
    expect(totalPlayedMinutes({ ...game, priorMinutes: 960 }, [session("2026-01-15", 60)])).toBe(1020);
  });
});

test.describe("Status and last played from a store's hours", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

  test("a game with hours and no status becomes Playing if recent, Paused if left alone @positive", () => {
    expect(statusFromHours({ progressStatus: "none" }, 270, daysAgo(3), now)).toBe("playing");
    expect(statusFromHours({ progressStatus: "none" }, 270, daysAgo(200), now)).toBe("paused");
    expect(statusFromHours({}, 270, null, now)).toBe("playing"); // typed-in hours have no date
  });

  test("a status that was set, or under an hour, is left alone @positive", () => {
    expect(statusFromHours({ progressStatus: "completed" }, 9000, daysAgo(1), now)).toBeNull();
    expect(statusFromHours({ progressStatus: "plan" }, 270, daysAgo(1), now)).toBeNull();
    expect(statusFromHours({ progressStatus: "none" }, 59, daysAgo(1), now)).toBeNull();
  });

  test("last played is the latest of the sessions and what Steam saw @positive", () => {
    const game = { providers: { steam: { lastPlayedAt: "2026-11-01T00:00:00Z" } } };
    expect(lastPlayedAt(game, [])?.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(lastPlayedAt(game, [{ startedAt: new Date("2026-12-01T00:00:00Z") }])?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(lastPlayedAt({}, [])).toBeNull();
  });
});
