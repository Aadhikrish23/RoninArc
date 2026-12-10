import { Button, Text, useToast } from "@chakra-ui/react";
import { useState } from "react";

import settingsApi from "../api/settingsApi";
import SettingsModal from "./SettingsModal";

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Changing the password doesn't ask for the current one: the link goes to the account's own
 * email, and opening it proves it's them (the same page as "Forgot password").
 */
export default function ChangePasswordModal({ isOpen, onClose }: Props) {
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const toast = useToast();

  const close = () => {
    setSent(null);
    onClose();
  };

  const send = async () => {
    setLoading(true);
    try {
      setSent(await settingsApi.sendPasswordLink());
    } catch (error: any) {
      toast({
        title: "Couldn't send the link",
        description: error?.response?.data?.error || error.message,
        status: "error",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <SettingsModal
      isOpen={isOpen}
      onClose={close}
      title="Change password"
      footer={
        sent ? (
          <Button colorScheme="purple" onClick={close}>
            Done
          </Button>
        ) : (
          <>
            <Button variant="ghost" mr={2} onClick={close}>
              Cancel
            </Button>
            <Button colorScheme="purple" isLoading={loading} onClick={send}>
              Email me a link
            </Button>
          </>
        )
      }
    >
      {sent ? (
        <Text aria-live="polite">{sent} Once you save the new password you are signed out everywhere, then sign in with it.</Text>
      ) : (
        <Text>We'll email a link to your account's email. Open it to set a new password; you don't need the old one.</Text>
      )}
    </SettingsModal>
  );
}
