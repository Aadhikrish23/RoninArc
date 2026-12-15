import { test, expect } from "@playwright/test";
import { totalPlayedMinutes } from "../../../backend/src/modules/playSession/playTotal";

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
