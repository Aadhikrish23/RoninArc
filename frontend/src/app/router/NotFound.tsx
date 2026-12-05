import {
  Box,
  Flex,
  Heading,
  Text,
  Button,
  VStack,
} from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";

function NotFound() {
  return (
    <Flex
      minH="100vh"
      bg="#0a0a0a"
      align="center"
      justify="center"
      px={4}
    >
      <Box
        w="full"
        maxW="md"
        bg="gray.800"
        borderRadius="xl"
        boxShadow="0 12px 40px rgba(159, 122, 234, 0.28)" borderWidth="1px" borderColor="whiteAlpha.100"
        p={10}
        textAlign="center"
      >
        <VStack spacing={4}>
          <Heading size="2xl" color="white">
            404
          </Heading>

          <Text fontSize="lg" color="gray.300">
            Nothing here.
          </Text>

          <Text fontSize="sm" color="gray.500">
            The path you seek does not exist, Ronin.
          </Text>

          <Button
            as={RouterLink}
            to="/"
            mt={4}
            size="md"
            colorScheme="purple"
            w="full"
          >
            Return home
          </Button>

          
        </VStack>
      </Box>
    </Flex>
  );
}

export default NotFound;
