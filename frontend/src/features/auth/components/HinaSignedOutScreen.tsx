import { useState } from "react";
import { Button, Heading, Text, VStack } from "@chakra-ui/react";

/**
 * RoninArc on Hina, after a log out or after Hina ended the sign-in (the password was changed there). The app stays on Hina:
 * its library is Hina's, so nothing else can be shown until the person signs in again.
 */
export default function HinaSignedOutScreen({ onSignedIn }: { onSignedIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const [unfinished, setUnfinished] = useState(false);

  const signIn = async () => {
    setBusy(true);
    setUnfinished(false);
    try {
      const result = await window.electronAPI?.hinaSignIn?.();
      if (result?.signedIn) onSignedIn();
      else setUnfinished(true);
    } catch {
      setUnfinished(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <VStack minH="100vh" justify="center" spacing={4} px={6} textAlign="center" role="main">
      <Heading size="lg">You're signed out of Hina</Heading>
      <Text color="ink.mute" maxW="420px">
        RoninArc keeps your library in Hina, so it needs your Hina sign-in to show it. Sign in again to carry on.
      </Text>
      <Button colorScheme="red" bg="#d62a26" color="white" _hover={{ bg: "#f04540" }} onClick={signIn} isLoading={busy} loadingText="Waiting for Hina">
        Sign in with Hina
      </Button>
      {unfinished && (
        <Text role="alert" color="red.400" fontSize="sm">
          The Hina sign-in wasn't finished. Try again when you're ready.
        </Text>
      )}
    </VStack>
  );
}
