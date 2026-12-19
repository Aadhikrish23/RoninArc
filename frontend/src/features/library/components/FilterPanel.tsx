import {
  Box,
  Button,
  Checkbox,
  Drawer,
  DrawerBody,
  DrawerCloseButton,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerOverlay,
  HStack,
  Input,
  SimpleGrid,
  Text,
} from "@chakra-ui/react";
import type { ReactNode } from "react";
import type { Collection } from "../../collections/types/collection";
import {
  ADDED_OPTIONS,
  EMPTY_FILTERS,
  PC_OPTIONS,
  RATING_OPTIONS,
  SOURCE_OPTIONS,
  STATUS_OPTIONS,
  TIME_OPTIONS,
  activeCount,
  hasRange,
  type FilterGroup,
  type FilterResult,
  type Filters,
} from "../utils/libraryFilters";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  filters: Filters;
  onChange: (filters: Filters) => void;
  counts: FilterResult["counts"];
  total: number;
  collections: Collection[];
  /** Only the PC app knows about this PC. */
  showPc: boolean;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box as="fieldset" mb={5}>
      <Text as="legend" fontSize="sm" fontWeight="bold" mb={2}>
        {title}
      </Text>
      {children}
    </Box>
  );
}

export default function FilterPanel({ isOpen, onClose, filters, onChange, counts, total, collections, showPc }: Props) {
  const choices = (group: FilterGroup, title: string, options: readonly { value: string; label: string }[]) => {
    const chosen = filters[group] as string[];
    return (
      <Group title={title}>
        <SimpleGrid columns={2} columnGap={4} rowGap={2}>
          {options.map(({ value, label }) => {
            const count = counts[group][value] ?? 0;
            const checked = chosen.includes(value);
            return (
              <Checkbox
                key={value}
                colorScheme="purple"
                isChecked={checked}
                aria-label={`${label} (${count})`}
                opacity={count || checked ? 1 : 0.55}
                onChange={() => onChange({ ...filters, [group]: checked ? chosen.filter((v) => v !== value) : [...chosen, value] })}
              >
                <HStack spacing={1.5} align="baseline">
                  <Text fontSize="sm">{label}</Text>
                  <Text fontSize="xs" color="ink.mute">
                    {count}
                  </Text>
                </HStack>
              </Checkbox>
            );
          })}
        </SimpleGrid>
      </Group>
    );
  };

  const genres = Object.keys(counts.genre)
    .sort((a, b) => a.localeCompare(b))
    .map((genre) => ({ value: genre, label: genre }));
  const shelves = collections.map((c) => ({ value: c._id, label: c.name }));

  return (
    <Drawer isOpen={isOpen} onClose={onClose} placement="right" size="sm">
      <DrawerOverlay />
      <DrawerContent bg="surface">
        <DrawerCloseButton />
        <DrawerHeader>Filters</DrawerHeader>
        <DrawerBody>
          {choices("status", "Status", STATUS_OPTIONS)}
          {choices("source", "Source", SOURCE_OPTIONS)}
          {showPc && choices("pc", "On this PC", PC_OPTIONS)}
          {choices("time", "Time played", TIME_OPTIONS)}
          {choices("rating", "My rating", RATING_OPTIONS)}
          {genres.length > 0 && choices("genre", "Genre", genres)}
          {shelves.length > 0 && choices("collection", "Collection", shelves)}
          {choices("added", "Added", ADDED_OPTIONS)}
          <Box mt={-2} mb={2}>
            <Text fontSize="sm" mb={2}>
              Custom range
              {hasRange(filters) && (
                <Text as="span" fontSize="xs" color="ink.mute" ml={1.5}>
                  {counts.added.custom}
                </Text>
              )}
            </Text>
            <SimpleGrid columns={2} columnGap={3}>
              {(["from", "to"] as const).map((end) => (
                <Box key={end}>
                  <Text fontSize="xs" color="ink.mute" mb={1} aria-hidden="true">
                    {end === "from" ? "From" : "To"}
                  </Text>
                  <Input
                    type="date"
                    size="sm"
                    aria-label={`Added ${end}`}
                    value={filters[end]}
                    onChange={(e) => onChange({ ...filters, [end]: e.target.value })}
                  />
                </Box>
              ))}
            </SimpleGrid>
            {filters.from && filters.to && filters.from > filters.to && (
              <Text fontSize="xs" color="red.400" mt={2} role="alert">
                From is after To, so nothing matches.
              </Text>
            )}
          </Box>
        </DrawerBody>
        <DrawerFooter gap={3} borderTopWidth="1px" borderColor="line">
          <Button variant="ghost" isDisabled={activeCount(filters) === 0} onClick={() => onChange(EMPTY_FILTERS)}>
            Clear all
          </Button>
          <Button colorScheme="purple" onClick={onClose}>
            {`Show ${total} ${total === 1 ? "game" : "games"}`}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
