import { Button, ButtonGroup, HStack, IconButton } from "@chakra-ui/react";
import { FiX } from "react-icons/fi";
import type { SavedView } from "../hooks/useBrowseFilters";

interface Props {
  builtIn: SavedView[];
  own: SavedView[];
  /** The name of the view the filters match, if any. */
  active: string | undefined;
  onPick: (view: SavedView) => void;
  onDelete: (name: string) => void;
}

/** One-press sets of filters: the built-in ones, then yours (each with its own delete button). */
export default function SavedViews({ builtIn, own, active, onPick, onDelete }: Props) {
  const look = (name: string) =>
    ({
      size: "sm",
      variant: name === active ? "solid" : "outline",
      colorScheme: name === active ? "purple" : undefined,
      "aria-pressed": name === active,
    }) as const;

  return (
    <HStack role="group" aria-label="Saved views" spacing={2} rowGap={2} wrap="wrap" mb={3}>
      {builtIn.map((view) => (
        <Button key={view.name} {...look(view.name)} borderRadius="full" onClick={() => onPick(view)}>
          {view.name}
        </Button>
      ))}
      {own.map((view) => (
        <ButtonGroup key={view.name} isAttached>
          <Button {...look(view.name)} borderLeftRadius="full" onClick={() => onPick(view)}>
            {view.name}
          </Button>
          <IconButton
            size="sm"
            variant={view.name === active ? "solid" : "outline"}
            colorScheme={view.name === active ? "purple" : undefined}
            borderRightRadius="full"
            borderLeftWidth={0}
            aria-label={`Delete view ${view.name}`}
            icon={<FiX />}
            onClick={() => onDelete(view.name)}
          />
        </ButtonGroup>
      ))}
    </HStack>
  );
}
