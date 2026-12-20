import { useAI } from "../context/AIContext";
import { Box, Flex, Text } from "@chakra-ui/react";
import type { JSX } from "react";
import type { Message, ClarificationOption } from "../types/conversation";
import MarkdownRenderer from "./MarkdownRenderer";
import type { Game } from "../../library/types/library";
import ExecutionSummary from "./ExecutionSummary";
import ClarificationCard from "./ClarificationCard";
import ErrorCard from "./ErrorCard";

interface MessageBubblesProps {
  messages: Message[];
  onSelectClarification: (option: ClarificationOption) => void;
  onRetry: (index: number) => void;
  /** The library, so names of owned games link to their page. */
  games: Game[];
  onOpenGame: () => void;
}

/** "Marvel's Spider-Man™" and "marvels spider man" are the same name. */
const nameKey = (title: string) => title.toLowerCase().replace(/['’™®©]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function gamePaths(games: Game[], links: Message["gameLinks"] = []) {
  const paths = new Map<string, string>();
  for (const g of games) paths.set(nameKey(g.title), `/library/game/${g.igdbId ?? g._id}`);
  // The reply's own links win: it knows which "God of War" it meant.
  for (const l of links) paths.set(nameKey(l.title), `/library/game/${l.id}`);
  return (title: string) => paths.get(nameKey(title));
}

export default function MessageBubbles({
  messages,
  onSelectClarification,
  onRetry,
  games,
  onOpenGame,
}: MessageBubblesProps): JSX.Element {
  const { settings } = useAI();
  return (
    <Box display="flex" flexDirection="column" gap={6} w="full">
      {messages.map((message, index) => {
        const isUser = message.sender === "user";
        const isFailed = message.assistantStatus === "FAILED" || message.status === "error";
        const time = new Date(message.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

        return (
          <Box key={message.id} w="full" pl={4} borderLeftWidth="2px" borderLeftColor={isUser ? "#d62a26" : "line"}>
            <Flex align="baseline" gap={3} mb={1.5}>
              <Text fontSize="11px" fontWeight={800} letterSpacing="0.16em" textTransform="uppercase" color={isUser ? "#d62a26" : "ink.mute"}>
                {isUser ? "You" : "Ronin"}
              </Text>
              <Text fontSize="11px" color="ink.mute">
                {time}
              </Text>
              {isUser && message.status === "sending" && (
                <Text fontSize="11px" color="ink.mute">
                  sending…
                </Text>
              )}
              {isUser && message.status === "error" && (
                <Text fontSize="11px" color="red.300">
                  Error
                </Text>
              )}
            </Flex>

            {isFailed && !isUser ? (
              <ErrorCard
                message={message.text}
                // Retrying only helps when the request never got through (offline, network);
                // an answer like "I couldn't find X" would just repeat.
                onRetry={message.status === "error" ? () => onRetry(index) : undefined}
              />
            ) : isUser ? (
              <Text fontSize="md" whiteSpace="pre-wrap" lineHeight="tall" color="ink">
                {message.text}
              </Text>
            ) : (
              <>
                <MarkdownRenderer content={message.text} gamePath={gamePaths(games, message.gameLinks)} onOpenGame={onOpenGame} />
                {settings.showTechnicalDetails && message.status === "sent" && message.metrics && <ExecutionSummary metrics={message.metrics} />}
              </>
            )}

            {!isUser && message.clarificationRequest && (
              <Box w="full" mt={3}>
                <ClarificationCard request={message.clarificationRequest} onSelectOption={onSelectClarification} />
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
