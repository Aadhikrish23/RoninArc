import { useState } from "react";
import { Button, Flex, FormControl, FormErrorMessage, HStack, Input, Tag, TagCloseButton, TagLabel, Wrap, WrapItem } from "@chakra-ui/react";
import type { Collection } from "../../collections/types/collection";
import {
  ADDED_OPTIONS,
  PC_OPTIONS,
  RATING_OPTIONS,
  SOURCE_OPTIONS,
  STATUS_OPTIONS,
  TIME_OPTIONS,
  EMPTY_FILTERS,
  hasRange,
  type FilterGroup,
  type Filters,
} from "../utils/libraryFilters";

interface Props {
  filters: Filters;
  collections: Collection[];
  onChange: (filters: Filters) => void;
  /** Saves these filters as a view; returns why not, if it can't. Absent when they already are one. */
  onSave?: (name: string) => string | null;
}

const rangeLabel = ({ from, to }: Filters) => (from && to ? `Added ${from} to ${to}` : from ? `Added from ${from}` : `Added up to ${to}`);

/** Every choice that is on, as a chip you can remove, with Clear all and Save view. */
export default function ActiveFilters({ filters, collections, onChange, onSave }: Props) {
  const [name, setName] = useState<string | null>(null);
  const [problem, setProblem] = useState("");

  const chips: { key: string; label: string; without: Filters }[] = [];
  const add = (group: FilterGroup, options: readonly { value: string; label: string }[], prefix = "") => {
    for (const { value, label } of options) {
      const values = filters[group] as string[];
      if (values.includes(value)) {
        chips.push({ key: `${group}:${value}`, label: prefix + label, without: { ...filters, [group]: values.filter((v) => v !== value) } });
      }
    }
  };
  const named = (values: string[], label: (v: string) => string) => values.map((value) => ({ value, label: label(value) }));
  add("status", STATUS_OPTIONS);
  add("source", SOURCE_OPTIONS);
  add("pc", PC_OPTIONS);
  add("time", TIME_OPTIONS, "Played: ");
  add("rating", RATING_OPTIONS, "Rating: ");
  add("genre", named(filters.genre, (v) => v));
  add("collection", named(filters.collection, (id) => collections.find((c) => c._id === id)?.name ?? "A collection"));
  add("added", ADDED_OPTIONS);
  if (hasRange(filters)) chips.push({ key: "range", label: rangeLabel(filters), without: { ...filters, from: "", to: "" } });

  if (chips.length === 0) return null;

  const save = () => {
    const refused = onSave?.(name ?? "");
    if (refused) setProblem(refused);
    else {
      setName(null);
      setProblem("");
    }
  };

  return (
    <Flex gap={3} rowGap={2} wrap="wrap" align="center" mb={6}>
      <Wrap as="ul" aria-label="Active filters" spacing={2} m={0}>
        {chips.map((chip) => (
          <WrapItem as="li" key={chip.key}>
            <Tag borderRadius="full" py={1} px={3}>
              <TagLabel>{chip.label}</TagLabel>
              <TagCloseButton aria-label={`Remove filter ${chip.label}`} onClick={() => onChange(chip.without)} />
            </Tag>
          </WrapItem>
        ))}
      </Wrap>
      <Button size="sm" variant="ghost" onClick={() => onChange(EMPTY_FILTERS)}>
        Clear all
      </Button>
      {onSave &&
        (name === null ? (
          <Button size="sm" variant="ghost" colorScheme="purple" onClick={() => setName("")}>
            Save view
          </Button>
        ) : (
          <FormControl
            as="form"
            w="auto"
            maxW="100%"
            isInvalid={Boolean(problem)}
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <HStack>
              <Input
                autoFocus
                size="sm"
                maxW="180px"
                maxLength={40}
                aria-label="View name"
                placeholder="View name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setProblem("");
                }}
                onKeyDown={(e) => e.key === "Escape" && setName(null)}
              />
              <Button size="sm" colorScheme="purple" type="submit">
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setName(null)}>
                Cancel
              </Button>
            </HStack>
            <FormErrorMessage>{problem}</FormErrorMessage>
          </FormControl>
        ))}
    </Flex>
  );
}
