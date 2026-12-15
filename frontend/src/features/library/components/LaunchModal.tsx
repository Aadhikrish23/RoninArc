import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  VStack,
  HStack,
  Input,
  Button,
  Text,
  Alert,
  AlertIcon,
} from "@chakra-ui/react";

import type { Game } from "../types/library";

interface LaunchModalProps {
  game: Game | null;

  launchPath: string;

  /** Why the dialog is open when it isn't the first time (the saved path stopped working). */
  notice?: string;

  onClose: () => void;

  onEditPath: () => void;

  onLaunch: () => void;

  /** Pick the game's folder instead of its .exe. */
  onPickFolder?: () => void;

  /** Programs found in the picked folder, when it isn't clear which one is the game. */
  choices?: string[];

  onChoose?: (path: string) => void;

  onLaunchLauncher?: (uri: string) => void;
}

export default function LaunchModal({
  game,
  launchPath,
  notice,
  onClose,
  onEditPath,
  onLaunch,
  onPickFolder,
  choices = [],
  onChoose,
}: LaunchModalProps) {
  if (!game) return null;

  return (
    <Modal
      isOpen={!!game}
      onClose={onClose}
      isCentered
    >
      <ModalOverlay />

      <ModalContent>
        <ModalHeader>
          Launch {game.title}
        </ModalHeader>

        <ModalCloseButton />

        <ModalBody>
          <VStack
            align="stretch"
            spacing={3}
          >
            {notice && (
              <Alert status="warning" borderRadius="md" fontSize="sm">
                <AlertIcon />
                {notice}
              </Alert>
            )}

            <Text
              fontSize="sm"
              color="ink.mute"
            >
              {onPickFolder ? "Pick the game's folder and RoninArc finds the program, or pick the .exe yourself." : "Choose the executable file for this game."}
            </Text>

            <HStack>
              <Input
                value={launchPath}
                isReadOnly
                placeholder="No path selected"
              />

              <Button
                size="sm"
                onClick={onEditPath}
              >
                Edit
              </Button>
            </HStack>

            {onPickFolder && (
              <Button size="sm" variant="outline" alignSelf="flex-start" onClick={onPickFolder}>
                Pick the game's folder
              </Button>
            )}

            {choices.length > 0 && (
              <VStack align="stretch" spacing={1} role="group" aria-label="Programs found">
                <Text fontSize="sm">Which one is the game?</Text>
                {choices.map((path) => (
                  <Button key={path} size="sm" variant="ghost" justifyContent="flex-start" title={path} onClick={() => onChoose?.(path)}>
                    <Text noOfLines={1} fontWeight={400}>{path.split(/[\\/]/).slice(-3).join("\\")}</Text>
                  </Button>
                ))}
              </VStack>
            )}

            {launchPath && (
              <Text
                fontSize="xs"
                color="ink.mute"
              >
                Path will be saved for future
                launches.
              </Text>
            )}

            {/* {game.providers &&
              Object.entries(game.providers).map(([providerKey, p]) => {
                if (!p || !p.installed) return null;
                const launcherUri = getProviderLauncherUri(providerKey, p);
                if (!launcherUri) return null;
                return (
                  <Button
                    key={providerKey}
                    size="sm"
                    colorScheme="teal"
                    variant="outline"
                    onClick={() => onLaunchLauncher?.(launcherUri)}
                    w="100%"
                  >
                    Launch via {providerKey.toUpperCase()} Launcher
                  </Button>
                );
              })} */}
          </VStack>
        </ModalBody>

        <ModalFooter>
          <Button
            variant="ghost"
            mr={3}
            onClick={onClose}
          >
            Cancel
          </Button>

          <Button
            colorScheme="purple"
            onClick={onLaunch}
            isDisabled={!launchPath}
          >
            Launch
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}