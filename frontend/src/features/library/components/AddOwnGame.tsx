import { useState } from "react";
import { Button, FormControl, FormLabel, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Text, useToast } from "@chakra-ui/react";
import { useLibrary } from "../hooks/useLibrary";
import { getErrorMessage } from "../../../shared/utils/error";

/** For a game the database doesn't have: add it by name. Its location is set afterwards, like any game. */
export default function AddOwnGame({ suggestedName, onAdded }: { suggestedName: string; onAdded: () => void }) {
  const { addGame } = useLibrary();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [genres, setGenres] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await addGame({
        custom: true,
        title: name.trim(),
        description: "",
        imageURL: "",
        exePath: "",
        tags: genres.split(",").map((g) => g.trim()).filter(Boolean).slice(0, 8),
        progressStatus: "plan",
      });
      setOpen(false);
      onAdded();
    } catch (error) {
      toast({ title: "Couldn't add the game", description: getErrorMessage(error), status: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Text fontSize="sm" color="ink.mute" textAlign="center">
        Not listed?{" "}
        <Button
          variant="link"
          size="sm"
          colorScheme="purple"
          onClick={() => {
            setName(suggestedName.trim());
            setGenres("");
            setOpen(true);
          }}
        >
          Add it yourself
        </Button>
      </Text>
      <Modal isOpen={open} onClose={() => setOpen(false)} isCentered>
        <ModalOverlay />
        <ModalContent borderRadius="xl" mx={4}>
          <ModalHeader>Add your own game</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl isRequired>
              <FormLabel>Name</FormLabel>
              <Input value={name} maxLength={150} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
            </FormControl>
            <FormControl mt={3}>
              <FormLabel>Genres</FormLabel>
              <Input value={genres} maxLength={200} placeholder="RPG, Indie" onChange={(e) => setGenres(e.target.value)} />
            </FormControl>
          </ModalBody>
          <ModalFooter gap={2}>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button colorScheme="purple" isDisabled={!name.trim()} isLoading={busy} onClick={() => void save()}>Add to library</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
