import { Box, Flex, Icon, Image, Text } from "@chakra-ui/react";
import { FiLayers } from "react-icons/fi";
import type { Game } from "../../library/types/library";

interface Props {
  games: Game[];
}

/** A box set: up to four cases fanned in a shallow 3D stack on a dark shelf. */
export default function CollectionCover({ games }: Props) {
  const covers = [...new Set(games.map((g) => g.imageURL).filter(Boolean))].slice(0, 4) as string[];

  if (covers.length === 0) {
    return (
      <Flex h="180px" bg="#0e0e10" borderTopRadius="xl" direction="column" align="center" justify="center" gap={2} color="gray.400">
        <Icon as={FiLayers} boxSize={7} aria-hidden />
        <Text fontSize="sm">{games.length === 0 ? "No games yet" : "No cover art"}</Text>
      </Flex>
    );
  }

  const n = covers.length;
  return (
    <Box h="180px" bg="#0e0e10" borderTopRadius="xl" overflow="hidden" position="relative" sx={{ perspective: "700px" }}>
      <Box position="absolute" left={0} right={0} bottom={0} h="26px" bg="#171719" />
      {covers.map((src, i) => {
        const k = i - (n - 1) / 2;
        return (
          <Image
            key={src}
            src={src}
            alt=""
            position="absolute"
            bottom="14px"
            left="50%"
            h="140px"
            w="104px"
            objectFit="cover"
            borderRadius="sm"
            boxShadow="0 10px 18px rgba(0,0,0,.55)"
            borderWidth="1px"
            borderColor="whiteAlpha.300"
            transition="transform .25s ease"
            style={{ transform: `translateX(calc(-50% + ${k * 52}px)) rotateY(${-k * 14}deg)`, zIndex: 10 - Math.abs(Math.round(k * 2)) }}
            sx={{ ".chakra-card:hover &, [role=group]:hover &": { transform: `translateX(calc(-50% + ${k * 62}px)) rotateY(${-k * 18}deg)` } }}
          />
        );
      })}
    </Box>
  );
}
