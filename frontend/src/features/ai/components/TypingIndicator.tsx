import { Box, Text } from "@chakra-ui/react";
import type { JSX } from "react";

/** The logo's arc, turning while the assistant works. */
export default function TypingIndicator(): JSX.Element {
  return (
    <Box display="flex" alignItems="center" gap={3} role="status" aria-label="The assistant is working">
      <style>{"@keyframes ronin-arc{to{transform:rotate(360deg)}}"}</style>
      <Box w="18px" h="18px" borderRadius="full" borderWidth="2px" borderColor="line" borderTopColor="#e5322d" style={{ animation: "ronin-arc 0.9s linear infinite" }} />
      <Text fontSize="xs" letterSpacing="0.12em" textTransform="uppercase" color="ink.mute">
        Working on it
      </Text>
    </Box>
  );
}
