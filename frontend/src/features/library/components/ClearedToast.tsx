import { Box, CloseButton, Flex, Text } from "@chakra-ui/react";
import { keyframes } from "@emotion/react";
import { FiAward } from "react-icons/fi";

const pop = keyframes`0% { transform: scale(.9); opacity: 0 } 60% { transform: scale(1.04); opacity: 1 } 100% { transform: scale(1) }`;
const shine = keyframes`from { transform: translateX(-120%) } to { transform: translateX(220%) }`;

/** The moment a game is finished: a card-style banner with a light sweep, not an ordinary toast. */
export default function ClearedToast({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <Flex
      role="status"
      position="relative"
      overflow="hidden"
      align="center"
      gap={3}
      pl={4}
      pr={2}
      py={3}
      bg="surface"
      color="ink"
      borderWidth="1px"
      borderColor="line"
      borderTopWidth="3px"
      borderTopColor="#d6a93a"
      borderRadius="md"
      shadow="xl"
      minW="280px"
      animation={`${pop} .45s cubic-bezier(.2,.8,.2,1)`}
    >
      <Box
        aria-hidden
        position="absolute"
        top={0}
        bottom={0}
        w="40%"
        bgGradient="linear(to-r, transparent, rgba(214,169,58,.35), transparent)"
        animation={`${shine} 1.2s ease-out .15s 1 both`}
      />
      <Box color="#d6a93a" fontSize="26px" position="relative"><FiAward /></Box>
      <Box position="relative" flex={1} minW={0}>
        <Text fontSize="xs" fontWeight={800} letterSpacing="0.14em" textTransform="uppercase" color="#d6a93a">Cleared</Text>
        <Text fontWeight={700} noOfLines={2}>{title}</Text>
      </Box>
      <CloseButton size="sm" onClick={onClose} position="relative" />
    </Flex>
  );
}
