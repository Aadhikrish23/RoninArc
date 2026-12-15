import { useState } from "react";
import { Button, HStack, NumberInput, NumberInputField, Text, useToast } from "@chakra-ui/react";
import libraryApi from "../api/libraryApi";
import type { Game } from "../types/library";
import { eventBus } from "../../../shared/events/EventBus";
import { getErrorMessage } from "../../../shared/utils/error";

const MAX_HOURS = 100000;

/** Hours played before RoninArc knew the game (another launcher, a copy from elsewhere). */
export default function PriorHours({ game }: { game: Game }) {
  const toast = useToast();
  const current = (game.priorMinutes ?? 0) / 60;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const hours = Number(value || 0);
    if (!Number.isFinite(hours) || hours < 0 || hours > MAX_HOURS) {
      toast({ title: `Enter hours between 0 and ${MAX_HOURS}`, status: "warning" });
      return;
    }
    setBusy(true);
    try {
      await libraryApi.updateGame(game._id, { priorMinutes: Math.round(hours * 60) });
      eventBus.publish("library.updated");
      eventBus.publish("dashboard.updated");
      setEditing(false);
    } catch (error) {
      toast({ title: "Couldn't save the hours", description: getErrorMessage(error), status: "error" });
    } finally {
      setBusy(false);
    }
  };

  const fromStore = Object.entries(game.providers ?? {}).find(([, p]) => p.playtimeMinutes)?.[0];

  if (!editing) {
    return (
      <HStack spacing={3} mt={1} flexWrap="wrap">
        {fromStore && (
          <Text fontSize="xs" color="ink.mute">Includes your {fromStore === "epic" ? "Epic" : "Steam"} hours.</Text>
        )}
        <Button
          variant="link"
          size="xs"
          colorScheme="gray"
          onClick={() => {
            setValue(current ? String(Math.round(current * 10) / 10) : "");
            setEditing(true);
          }}
        >
          {current ? "Change earlier hours" : "Add hours played before"}
        </Button>
      </HStack>
    );
  }

  return (
    <HStack mt={2}>
      <NumberInput size="sm" maxW="130px" min={0} max={MAX_HOURS} value={value} onChange={setValue}>
        <NumberInputField autoFocus aria-label="Hours played before" placeholder="Hours" onKeyDown={(e) => e.key === "Enter" && void save()} />
      </NumberInput>
      <Button size="sm" colorScheme="purple" isLoading={busy} onClick={() => void save()}>Save</Button>
      <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
    </HStack>
  );
}
