import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  Image,
  IconButton,
  Text,
  Tooltip,
} from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { FiTrash2, FiX } from "react-icons/fi";
import { useAI } from "../context/AIContext";
import { useLibrary } from "../../library/hooks/useLibrary";
import MessageBubbles from "./MessageBubbles";
import TypingIndicator from "./TypingIndicator";
import ChatInput from "./ChatInput";

/** Questions are safe to send in one click; anything that changes the library only fills the box. */
const QUESTION_PROMPTS = ["What should I play tonight?", "What's in my backlog?"];

interface AIChatPanelProps {
  onClose: () => void;
}

/** The whole assistant conversation, laid out as a command log in a side panel. */
export default function AIChatPanel({ onClose }: AIChatPanelProps): JSX.Element {
  const { messages, isTyping, sendMessage, clearConversation, retry } = useAI();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // Examples about the user's own games ("I finished Celeste" used to be sent for everyone, and
  // marked Celeste Completed for players who didn't even own it).
  const { games } = useLibrary();
  const playing = games.find((g) => g.progressStatus === "playing");
  const unrated = games.find((g) => g.progressStatus === "completed" && typeof g.rating !== "number");
  const actionPrompts = [
    ...(games.length === 0 ? ["Add Hades"] : []),
    ...(playing ? [`I finished ${playing.title}`] : []),
    ...(unrated ? [`Rate ${unrated.title} 9`] : []),
  ];
  const [draft, setDraft] = useState<{ text: string; key: number }>();
  // Clearing wipes the whole chat, so it takes a second click to confirm.
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    if (!confirmClear) return;
    const id = setTimeout(() => setConfirmClear(false), 4000);
    return () => clearTimeout(id);
  }, [confirmClear]);

  const openedRef = useRef(false);
  useEffect(() => {
    const firstOpen = !openedRef.current;
    const behavior = firstOpen ? "auto" : "smooth";
    openedRef.current = true;
    // Wait a frame so the modal has laid out the messages before scrolling.
    const id = requestAnimationFrame(() => messagesEndRef.current?.scrollIntoView({ behavior, block: "end" }));
    // On open, scroll again once the slide-in animation and long replies have settled
    // (it reopened mid-history otherwise).
    const settle = firstOpen ? setTimeout(() => messagesEndRef.current?.scrollIntoView({ block: "end" }), 350) : undefined;
    return () => {
      cancelAnimationFrame(id);
      if (settle) clearTimeout(settle);
    };
  }, [messages, isTyping]);

  return (
    <Flex direction="column" h="full" overflow="hidden" bg="surface">
      <Flex as="header" align="center" gap={3} px={5} py={3} borderBottomWidth="1px" borderColor="line" borderTopWidth="3px" borderTopColor="#e5322d">
        <Image src="./logo-mark.png" alt="" boxSize="34px" borderRadius="full" />
        <Box flex="1" minW={0}>
          <Heading as="h2" size="sm" letterSpacing="0.18em" textTransform="uppercase">
            Ronin
          </Heading>
          <Text fontSize="xs" color="ink.mute">
            {isTyping ? "Working on it…" : "Standing by"}
          </Text>
        </Box>
        <HStack spacing={1}>
          <Button
            leftIcon={<FiTrash2 />}
            size="sm"
            colorScheme="red"
            onClick={() => {
              if (!confirmClear) return setConfirmClear(true);
              setConfirmClear(false);
              clearConversation();
            }}
            variant={confirmClear ? "solid" : "ghost"}
            isDisabled={messages.length === 0 || isTyping}
          >
            {confirmClear ? "Clear chat?" : "Clear"}
          </Button>
          <Tooltip label="Close">
            <IconButton aria-label="Close assistant" icon={<FiX />} size="sm" variant="ghost" onClick={onClose} />
          </Tooltip>
        </HStack>
      </Flex>

      <Box flex="1" overflowY="auto" px={{ base: 4, md: 5 }} py={5} display="flex" flexDirection="column">
        <Box w="full" flex="1">
          {messages.length === 0 ? (
            <Flex direction="column" justify="center" minH="full" py={8}>
              <Text fontSize="11px" fontWeight={800} letterSpacing="0.16em" textTransform="uppercase" color="ink.mute">
                Your library, by command
              </Text>
              <Heading size="lg" mt={2} mb={3} lineHeight={1.05} letterSpacing="-0.02em">
                What's the move?
              </Heading>
              <Text color="ink.mute" fontSize="sm" mb={6}>
                Add games, change a status, rate, take a note, build a collection, or ask what to play next.
              </Text>
              <Box borderTopWidth="1px" borderColor="line">
                {[...QUESTION_PROMPTS.map((p) => ({ p, send: true })), ...actionPrompts.map((p) => ({ p, send: false }))].map(({ p, send }) => (
                  <Flex
                    as="button"
                    key={p}
                    w="full"
                    align="center"
                    gap={3}
                    py={3}
                    textAlign="left"
                    borderBottomWidth="1px"
                    borderColor="line"
                    _hover={{ bg: "hover", "& > span": { color: "#ff5c55" } }}
                    onClick={() => (send ? sendMessage(p) : setDraft({ text: p, key: Date.now() }))}
                  >
                    <Box as="span" color="ink.mute" fontWeight={800}>
                      ›
                    </Box>
                    <Text flex={1}>{p}</Text>
                  </Flex>
                ))}
              </Box>
            </Flex>
          ) : (
            <MessageBubbles
              messages={messages}
              onSelectClarification={(option) => sendMessage(option.label)}
              onRetry={(index) => {
                const failedMsg = messages[index];
                if (failedMsg) retry(failedMsg.id);
              }}
            />
          )}

          {isTyping && (
            <Box mt={5}>
              <TypingIndicator />
            </Box>
          )}

          <div ref={messagesEndRef} />
        </Box>
      </Box>

      <ChatInput onSendMessage={sendMessage} isDisabled={isTyping} draft={draft} />
    </Flex>
  );
}
