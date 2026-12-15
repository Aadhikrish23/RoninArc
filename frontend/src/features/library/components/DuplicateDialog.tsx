import { useRef } from "react";
import { AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay, Button } from "@chakra-ui/react";

/** "You already have this": keep one entry, or really add a second. */
export default function DuplicateDialog({ message, onAnswer }: { message: string; onAnswer: (addAnyway: boolean) => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog isOpen isCentered leastDestructiveRef={keep} onClose={() => onAnswer(false)}>
      <AlertDialogOverlay />
      <AlertDialogContent borderRadius="xl" mx={4}>
        <AlertDialogHeader fontSize="lg">{message}</AlertDialogHeader>
        <AlertDialogBody>Adding it again makes a second entry with the same title.</AlertDialogBody>
        <AlertDialogFooter gap={2}>
          <Button ref={keep} colorScheme="purple" onClick={() => onAnswer(false)}>
            Don't add
          </Button>
          <Button variant="ghost" onClick={() => onAnswer(true)}>
            Add a second copy
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
