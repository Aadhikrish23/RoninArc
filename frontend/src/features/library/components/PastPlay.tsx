import { useCallback, useEffect, useState } from "react";
import { Button, HStack, IconButton, Input, NumberInput, NumberInputField, Select, Text, useToast, VStack } from "@chakra-ui/react";
import { FiX } from "react-icons/fi";
import playSessionApi from "../../playSession/api/playSessionApi";
import type { PastPlay as PastPlayEntry } from "../../playSession/types/playSession";
import type { Game } from "../types/library";
import { eventBus } from "../../../shared/events/EventBus";
import { getErrorMessage } from "../../../shared/utils/error";
import { useRemoteChange } from "../../../shared/sync/useRemoteChange";

type Precision = "day" | "month" | "year";

const MAX_HOURS = 100000;

/** "2023-12-25" · "2023-12" · "2023": what the user typed, as the API expects it. */
const normalize = (precision: Precision, value: string) => (precision === "year" ? value.trim() : value);

const describe = (entry: PastPlayEntry) => {
  const d = new Date(entry.startedAt);
  if (entry.precision === "year") return String(d.getFullYear());
  if (entry.precision === "month") return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
};

/** Put hours played before RoninArc on the day, month or year they were played. */
export default function PastPlay({ game }: { game: Game }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<PastPlayEntry[]>([]);
  const [hours, setHours] = useState("");
  const [precision, setPrecision] = useState<Precision>("month");
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setEntries(await playSessionApi.getPastPlay(game._id));
    } catch {
      setEntries([]);
    }
  }, [game._id]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  // Past play added or removed on another device, while the panel is open: the list is read again, and stays as it is if that fails.
  useRemoteChange(() => {
    if (open) void playSessionApi.getPastPlay(game._id).then(setEntries).catch(() => undefined);
  });

  const changed = () => {
    eventBus.publish("library.updated");
    eventBus.publish("dashboard.updated");
    void load();
  };

  const add = async () => {
    const h = Number(hours);
    if (!Number.isFinite(h) || h <= 0 || h > MAX_HOURS) {
      toast({ title: `Enter hours between 0 and ${MAX_HOURS}`, status: "warning" });
      return;
    }
    const value = normalize(precision, when);
    if (!value) {
      toast({ title: precision === "year" ? "Enter a year" : "Pick when you played", status: "warning" });
      return;
    }
    setBusy(true);
    try {
      await playSessionApi.addPastPlay(game._id, Math.round(h * 60), value);
      setHours("");
      setWhen("");
      changed();
    } catch (error) {
      toast({ title: "Couldn't save that", description: getErrorMessage(error), status: "error" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await playSessionApi.deletePastPlay(game._id, id);
      changed();
    } catch (error) {
      toast({ title: "Couldn't remove it", description: getErrorMessage(error), status: "error" });
    }
  };

  if (!open) {
    return (
      <Button variant="link" size="xs" colorScheme="gray" mt={1} onClick={() => setOpen(true)}>
        When did you play it?
      </Button>
    );
  }

  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  return (
    <VStack align="stretch" spacing={2} mt={2} role="group" aria-label="When did you play it?">
      <Text fontSize="xs" color="ink.mute">
        Put hours on the day, month or year you played them. They show in the Dashboard’s Week, Month and Year views and add to this game’s total.
        If you already typed the same hours under “earlier hours”, lower that number so they aren’t counted twice.
      </Text>
      <HStack flexWrap="wrap">
        <NumberInput size="sm" maxW="100px" min={0} max={MAX_HOURS} value={hours} onChange={setHours}>
          <NumberInputField aria-label="Hours played" placeholder="Hours" />
        </NumberInput>
        <Select
          size="sm"
          maxW="110px"
          aria-label="How exact"
          value={precision}
          onChange={(e) => {
            setPrecision(e.target.value as Precision);
            setWhen("");
          }}
        >
          <option value="day">On a day</option>
          <option value="month">In a month</option>
          <option value="year">In a year</option>
        </Select>
        {precision === "year" ? (
          <NumberInput size="sm" maxW="100px" min={1990} max={now.getFullYear()} value={when} onChange={setWhen}>
            <NumberInputField aria-label="Year" placeholder="Year" />
          </NumberInput>
        ) : (
          <Input
            size="sm"
            maxW="170px"
            type={precision === "month" ? "month" : "date"}
            aria-label={precision === "month" ? "Month" : "Day"}
            min="1990-01"
            max={precision === "month" ? today.slice(0, 7) : today}
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        )}
        <Button size="sm" colorScheme="purple" isLoading={busy} onClick={() => void add()}>
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Done
        </Button>
      </HStack>
      {entries.length > 0 && (
        <VStack as="ul" align="stretch" spacing={0} listStyleType="none" aria-label="Dated earlier play">
          {entries.map((e) => (
            <HStack as="li" key={e._id} justify="space-between" fontSize="sm">
              <Text>
                {describe(e)} · {Math.round((e.durationMinutes / 60) * 10) / 10} h
              </Text>
              <IconButton size="xs" variant="ghost" aria-label={`Remove ${describe(e)}`} icon={<FiX />} onClick={() => void remove(e._id)} />
            </HStack>
          ))}
        </VStack>
      )}
    </VStack>
  );
}
