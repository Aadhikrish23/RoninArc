import { Box, Flex, IconButton, Text, Textarea } from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import type { JSX, KeyboardEvent, ChangeEvent } from "react";
import { FiCornerDownLeft } from "react-icons/fi";

interface ChatInputProps {
  onSendMessage: (text: string) => void;
  isDisabled: boolean;
  /** Text to put in the box for the user to finish or send ("I finished Hades"); `key` re-applies the same text. */
  draft?: { text: string; key: number };
}

/** One prompt line: a red chevron, the text, Enter to send. */
export default function ChatInput({ onSendMessage, isDisabled, draft }: ChatInputProps): JSX.Element {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!draft) return;
    setText(draft.text);
    inputRef.current?.focus();
  }, [draft]);

  // Never disable the box: a disabled field loses focus and the next key typed would close the panel.
  // Typing ahead is fine; sending waits.
  useEffect(() => {
    if (!isDisabled) inputRef.current?.focus();
  }, [isDisabled]);

  const handleSend = () => {
    if (!text.trim() || isDisabled) return;
    onSendMessage(text);
    setText("");
  };
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <Box px={5} pt={3} pb={4} borderTopWidth="1px" borderColor="line" bg="surface.deep">
      <Flex align="flex-start" gap={3}>
        <Text aria-hidden color="#e5322d" fontWeight={800} fontSize="xl" lineHeight="38px">
          ›
        </Text>
        <Textarea
          // Takes focus when the panel opens.
          data-autofocus
          placeholder={isDisabled ? "Processing..." : "Type a message..."}
          value={text}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          ref={inputRef}
          aria-busy={isDisabled}
          variant="unstyled"
          resize="none"
          rows={1}
          minH="38px"
          maxH="150px"
          py="7px"
          fontSize="md"
        />
        <IconButton aria-label="Send message" icon={<FiCornerDownLeft />} size="sm" mt="3px" borderRadius="sm" bg="#e5322d" color="white" _hover={{ bg: "#f04540" }} _disabled={{ bg: "line", color: "ink.mute", cursor: "not-allowed" }} onClick={handleSend} isDisabled={!text.trim() || isDisabled} />
      </Flex>
      <Text mt={2} ml={7} fontSize="11px" color="ink.mute">
        Enter to send · Shift+Enter for a new line
      </Text>
    </Box>
  );
}
