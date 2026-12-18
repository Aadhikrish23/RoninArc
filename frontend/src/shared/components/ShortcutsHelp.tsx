import { Kbd, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Table, Tbody, Td, Tr } from "@chakra-ui/react";
import { SHORTCUTS } from "../hooks/useKeyboardShortcuts";

export default function ShortcutsHelp({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} isCentered size="sm">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>Keyboard shortcuts</ModalHeader>
        <ModalCloseButton />
        <ModalBody pb={5}>
          <Table size="sm" variant="simple">
            <Tbody>
              {SHORTCUTS.map((s) => (
                <Tr key={s.keys}>
                  <Td px={0}>{s.keys.split(" then ").map((k, i) => (i ? [" then ", <Kbd key={k}>{k}</Kbd>] : <Kbd key={k}>{k}</Kbd>))}</Td>
                  <Td>{s.does}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
