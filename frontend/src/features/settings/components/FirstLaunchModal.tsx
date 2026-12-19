import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Text,
  Button,
  VStack,
} from "@chakra-ui/react";

import { useEffect, useState } from "react";
import { useNavigate } from "../../../shared/runtime/router";

export default function FirstLaunchModal() {
  const [isOpen, setIsOpen] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const hasSeenWizard = localStorage.getItem("roninarc_import_wizard_seen");

    if (!hasSeenWizard) {
      setIsOpen(true);
    }
  }, []);

  const handleSkip = () => {
    localStorage.setItem("roninarc_import_wizard_seen", "true");
    setIsOpen(false);
  };

  const handleContinue = () => {
    localStorage.setItem("roninarc_import_wizard_seen", "true");
    setIsOpen(false);
    navigate("/settings");
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleSkip}
      isCentered
    >
      <ModalOverlay />

      <ModalContent>
        <ModalHeader>Welcome to RoninArc</ModalHeader>

        <ModalBody>
          <VStack align="start" spacing={3}>
            <Text>Connect Steam or Epic Games to import the games you own.</Text>
            <Text fontSize="sm" color="ink.mute">
              You can do this any time in Settings.
            </Text>
          </VStack>
        </ModalBody>

        <ModalFooter gap={3}>
          <Button variant="ghost" onClick={handleSkip}>
            Skip
          </Button>

          <Button colorScheme="purple" onClick={handleContinue}>
            Set Up Connections
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
