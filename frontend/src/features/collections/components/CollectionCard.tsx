import { Box, Flex, Heading, Icon, Image, Text } from "@chakra-ui/react";
import { useNavigate } from "../../../shared/runtime/router";
import { FiLayers } from "react-icons/fi";

import type { Collection } from "../types/collection";

interface Props {
  collection: Collection;
  onDelete: (collectionId: string) => void;
  onRemoveGame: (collectionId: string, gameId: string) => void;
}

/** A compact tile: up to three covers fanned beside the name and how many games it holds. */
export default function CollectionCard({ collection }: Props) {
  const navigate = useNavigate();
  const games = collection.gameIds;
  const covers = [...new Set(games.map((g) => g.imageURL).filter(Boolean))].slice(0, 3) as string[];

  return (
    <Flex
      role="group"
      tabIndex={0}
      cursor="pointer"
      align="center"
      gap={4}
      h="96px"
      px={4}
      w="100%"
      minW={0}
      bg="surface"
      borderWidth="1px"
      borderColor="line"
      borderRadius="xl"
      transition="transform .2s, border-color .2s"
      _hover={{ transform: "translateY(-3px)", borderColor: "purple.400" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "purple.400", outlineOffset: "2px" }}
      onClick={() => navigate(`/collections/${collection._id}`)}
      onKeyDown={(e) => {
        if (e.key === "Enter") navigate(`/collections/${collection._id}`);
      }}
    >
      <Box position="relative" w="92px" h="68px" flexShrink={0}>
        {covers.length === 0 ? (
          <Flex h="62px" w="46px" m="3px auto" align="center" justify="center" borderRadius="4px" borderWidth="1px" borderStyle="dashed" borderColor="line" color="ink.mute">
            <Icon as={FiLayers} aria-hidden />
          </Flex>
        ) : (
          covers.map((src, i) => (
            <Image
              key={src}
              src={src}
              alt=""
              position="absolute"
              top="4px"
              left={`${i * 22 + (3 - covers.length) * 11}px`}
              w="46px"
              h="62px"
              objectFit="cover"
              borderRadius="4px"
              borderWidth="1px"
              borderColor="whiteAlpha.400"
              boxShadow="0 4px 10px rgba(0,0,0,.4)"
              transform={`rotate(${(i - (covers.length - 1) / 2) * 9}deg)`}
              transition="transform .2s"
              _groupHover={{ transform: `rotate(${(i - (covers.length - 1) / 2) * 14}deg)` }}
            />
          ))
        )}
      </Box>
      <Box flex={1} minW={0}>
        <Heading as="h3" size="sm" noOfLines={1} title={collection.name}>
          {collection.name}
        </Heading>
        <Text fontSize="sm" color="ink.mute">
          {games.length} {games.length === 1 ? "game" : "games"}
        </Text>
      </Box>
    </Flex>
  );
}
