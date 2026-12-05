import { useEffect, useState } from "react";
import { Box, Button, Heading, Progress, Text, VStack } from "@chakra-ui/react";

type UpdateStatus = Awaited<ReturnType<NonNullable<NonNullable<Window["electronAPI"]>["getUpdateStatus"]>>>;

/**
 * The desktop app is blocked until it is on the newest version: when the updater finds one, this
 * covers the whole window and can't be closed (no button, no Esc, no click-away). It downloads in
 * the background, then offers "Restart and update". Offline or a failed check shows nothing; only
 * a version that exists and isn't installed blocks. Not shown in the browser.
 */
export default function UpdateGate() {
  const api = typeof window !== "undefined" ? window.electronAPI : undefined;
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  // Quick while something is happening (checking right after launch, downloading), slow otherwise.
  const pollMs = !status || status.state === "checking" || status.state === "downloading" ? 1500 : 30_000;

  useEffect(() => {
    if (!api?.getUpdateStatus) return;
    let alive = true;
    const poll = () => api.getUpdateStatus?.().then((s) => alive && setStatus(s)).catch(() => {});
    poll();
    const timer = setInterval(poll, pollMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, pollMs]);

  if (!status?.required) return null;

  const failed = status.state === "error";
  const ready = status.state === "ready";
  const version = status.version ? ` ${status.version}` : "";

  return (
    <Box
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="update-gate-title"
      aria-describedby="update-gate-text"
      position="fixed"
      inset={0}
      zIndex={2000}
      bg="blackAlpha.900"
      display="flex"
      alignItems="center"
      justifyContent="center"
      px={4}
    >
      <VStack bg="gray.800" color="white" borderRadius="xl" p={8} maxW="460px" w="full" spacing={4} align="stretch" boxShadow="0 12px 40px rgba(0,0,0,0.5)">
        <Heading id="update-gate-title" size="md">
          Update required
        </Heading>
        <Text id="update-gate-text" color="gray.300">
          {failed
            ? `RoninArc${version} couldn't be downloaded. Check your internet connection and try again.`
            : ready
              ? `RoninArc${version} is ready. Restart to finish updating. Your library is kept.`
              : `A new version of RoninArc${version} is available. It is downloading now${status.percent ? ` (${status.percent}%)` : ""}.`}
        </Text>
        {!failed && !ready && <Progress aria-label="Download progress" value={status.percent ?? 0} isIndeterminate={!status.percent} size="sm" borderRadius="full" colorScheme="purple" />}
        {ready && (
          <Button colorScheme="purple" autoFocus onClick={() => api?.installUpdate?.()}>
            Restart and update
          </Button>
        )}
        {failed && (
          <Button colorScheme="purple" autoFocus onClick={() => api?.checkForUpdates?.().then(setStatus).catch(() => {})}>
            Try again
          </Button>
        )}
      </VStack>
    </Box>
  );
}
