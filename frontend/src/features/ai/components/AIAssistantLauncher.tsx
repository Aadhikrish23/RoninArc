/* eslint-disable react-refresh/only-export-components */
import { Button, Drawer, DrawerContent, DrawerOverlay, Image, useDisclosure } from "@chakra-ui/react";
import { host } from "../../../shared/runtime/host";
import { createContext, useContext, useEffect, useRef } from "react";
import { useLocation } from "../../../shared/runtime/router";
import type { JSX, ReactNode } from "react";
import AIChatPanel from "./AIChatPanel";

interface AIAssistantLauncherValue {
  open: () => void;
  close: () => void;
  isOpen: boolean;
}

const AIAssistantLauncherContext = createContext<AIAssistantLauncherValue | undefined>(undefined);

/**
 * Quick access to the AI assistant from every signed-in page: a floating
 * button in the corner that opens the chat in a modal. The conversation lives
 * in AIContext, so closing the modal keeps it.
 */
export function AIAssistantLauncherProvider({ children }: { children: ReactNode }): JSX.Element {
  const { isOpen, onOpen, onClose } = useDisclosure();
  const { pathname } = useLocation();
  const lastPath = useRef(pathname);

  // Going to another page closes the chat, so it never sits over the page you just opened.
  // Old #/ai links open it and then redirect to the library: that hop keeps it open.
  useEffect(() => {
    if (lastPath.current !== pathname && lastPath.current !== "/ai") onClose();
    lastPath.current = pathname;
  }, [pathname, onClose]);

  return (
    <AIAssistantLauncherContext.Provider value={{ open: onOpen, close: onClose, isOpen }}>
      {children}

      {!isOpen && (
        <Button
          aria-label="Open AI Assistant"
          leftIcon={<Image src={host.asset("logo-mark.png")} alt="" boxSize="26px" borderRadius="full" />}
          onClick={onOpen}
          position="fixed"
          bottom={6}
          right={6}
          zIndex="sticky"
          h="48px"
          pl={2}
          pr={5}
          borderRadius="full"
          bg="surface"
          color="ink"
          borderWidth="1px"
          borderColor="#d62a26"
          _hover={{ bg: "hover", transform: "translateY(-2px)" }}
          _active={{ bg: "hover" }}
          shadow="xl"
          transition="all 0.2s"
        >
          Ask Ronin
        </Button>
      )}

      <Drawer isOpen={isOpen} onClose={onClose} placement="right" size="md">
        <DrawerOverlay />
        <DrawerContent aria-label="AI Assistant" bg="surface" maxW="min(480px, 100vw)">
          <AIChatPanel onClose={onClose} />
        </DrawerContent>
      </Drawer>
    </AIAssistantLauncherContext.Provider>
  );
}

export function useAIAssistantLauncher(): AIAssistantLauncherValue {
  const ctx = useContext(AIAssistantLauncherContext);
  if (!ctx) throw new Error("useAIAssistantLauncher must be used inside AIAssistantLauncherProvider");
  return ctx;
}
