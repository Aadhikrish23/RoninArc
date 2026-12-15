import { Button, SimpleGrid, Text } from "@chakra-ui/react";
import { FiPlus } from "react-icons/fi";
import CollectionCard from "../../collections/components/CollectionCard";
import type { Collection } from "../../collections/types/collection";

interface CollectionCarouselProps {
  collections: Collection[];
  onDelete: (collectionId: string) => void;
  onRemoveGame: (collectionId: string, gameId: string) => void;
  onCreate: () => void;
  emptyMessage?: string;
}

/** Every collection as a tile, wrapping onto new rows, with the tile that makes a new one. */
export default function CollectionCarousel({
  collections,
  onDelete,
  onRemoveGame,
  onCreate,
  emptyMessage = "No collections created yet.",
}: CollectionCarouselProps) {
  return (
    <>
      {collections.length === 0 && <Text color="ink.mute">{emptyMessage}</Text>}
      <SimpleGrid minChildWidth="270px" spacing={3}>
        {collections.map((collection) => (
          <CollectionCard key={collection._id} collection={collection} onDelete={onDelete} onRemoveGame={onRemoveGame} />
        ))}
        <Button variant="outline" h="96px" borderRadius="xl" borderStyle="dashed" colorScheme="purple" leftIcon={<FiPlus />} onClick={onCreate}>
          New collection
        </Button>
      </SimpleGrid>
    </>
  );
}
