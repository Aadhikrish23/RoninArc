import { Flex, Heading } from "@chakra-ui/react";

export default function LibraryHeader() {
  return (
    <Flex direction="column" gap={2} mb={6}>
      <Heading as="h1" size="lg">My Library</Heading>

    </Flex>
  );
}