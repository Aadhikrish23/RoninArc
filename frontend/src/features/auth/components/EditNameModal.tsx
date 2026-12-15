import { useState, type RefObject } from "react";
import { Button, FormControl, FormLabel, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Text, useToast } from "@chakra-ui/react";

import authApi from "../api/authApi";
import { useAuth } from "../context/AuthContext";
import { getErrorMessage } from "../../../shared/utils/error";

/** Change the name RoninArc calls you. Your sign-in email stays the same. */
export default function EditNameModal({ isOpen, onClose, finalFocusRef }: { isOpen: boolean; onClose: () => void; finalFocusRef?: RefObject<HTMLButtonElement | null> }) {
  const { user, updateUser } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    const next = name.trim();
    if (!next) return setProblem("Enter a name.");
    setBusy(true);
    setProblem(null);
    try {
      const data = await authApi.setName(next);
      updateUser({ name: data.displayName ?? data.name });
      toast({ title: "Name updated", status: "success", duration: 3000, isClosable: true });
      onClose();
    } catch (error) {
      setProblem(getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered finalFocusRef={finalFocusRef}>
      <ModalOverlay />
      <ModalContent borderRadius="xl" mx={4}>
        <ModalHeader>Edit your name</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <FormControl>
            <FormLabel>Name</FormLabel>
            <Input value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
          </FormControl>
          {problem && (
            <Text role="alert" color="red.400" fontSize="sm" mt={2}>
              {problem}
            </Text>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button colorScheme="purple" onClick={save} isLoading={busy}>
            Save
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
