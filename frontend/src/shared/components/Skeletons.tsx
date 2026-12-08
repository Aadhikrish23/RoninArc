import { Box, Flex, SimpleGrid, Skeleton, SkeletonText, VStack } from "@chakra-ui/react";

/* Placeholders shaped like the page that is on its way. No spinners, no "Loading..." text. */

const COLUMNS = { base: 1, sm: 2, md: 3, lg: 4 };

export function GameGridSkeleton({ count = 8 }: { count?: number }) {
  return (
    <SimpleGrid columns={COLUMNS} spacing={6} w="100%" aria-busy="true">
      {Array.from({ length: count }, (_, i) => (
        <Box key={i} borderWidth="1px" borderRadius="xl" overflow="hidden">
          <Skeleton h="180px" />
          <Box p={4}>
            <Skeleton h="18px" w="70%" />
            <SkeletonText mt={4} noOfLines={2} spacing={3} skeletonHeight={2} />
            <Skeleton mt={4} h="32px" borderRadius="md" />
          </Box>
        </Box>
      ))}
    </SimpleGrid>
  );
}

export function GameDetailsSkeleton() {
  return (
    <Box maxW="1400px" mx="auto" px={6} py={8} aria-busy="true">
      <Skeleton h="16px" w="260px" mb={4} />
      <Skeleton h="40px" w="90px" mb={6} />
      <Skeleton h={{ base: "220px", md: "400px" }} borderRadius="2xl" />
      <Skeleton mt={6} h="110px" borderRadius="xl" />
      <SimpleGrid columns={{ base: 2, md: 4 }} spacing={4} mt={6}>
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} h="90px" borderRadius="xl" />
        ))}
      </SimpleGrid>
      <Skeleton mt={10} h="22px" w="120px" />
      <SkeletonText mt={5} maxW="75ch" noOfLines={5} spacing={4} />
    </Box>
  );
}

export function CollectionSkeleton() {
  return (
    <Box maxW="1400px" mx="auto" px={6} py={8}>
      <Skeleton h="36px" w="280px" />
      <Skeleton mt={4} h="16px" w="180px" />
      <Flex my={8} gap={3}>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} h="32px" w="100px" borderRadius="md" />
        ))}
      </Flex>
      <GameGridSkeleton />
    </Box>
  );
}

export function NoteListSkeleton() {
  return (
    <VStack align="stretch" spacing={3} aria-busy="true">
      <Skeleton h="56px" borderRadius="md" />
      <Skeleton h="56px" borderRadius="md" />
    </VStack>
  );
}

/** Before we know who is signed in: a page title and a grid. */
export function PageSkeleton() {
  return (
    <Box maxW="1400px" mx="auto" px={6} py={8}>
      <Skeleton h="36px" w="240px" mb={8} />
      <GameGridSkeleton />
    </Box>
  );
}
