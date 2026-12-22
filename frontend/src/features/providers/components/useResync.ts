import { useToast } from "@chakra-ui/react";

/** The Resync button. A server may answer before the work is done (`queued`): say so, since nothing on screen changes yet. */
export function useResync(resync: () => Promise<{ queued?: boolean } | undefined>, store: string) {
  const toast = useToast();
  return async () => {
    const result = await resync();
    if (result?.queued) {
      toast({
        title: `${store} resync started`,
        description: "It runs in the background. Reload the page in a little while to see new games.",
        status: "info",
        duration: 6000,
        isClosable: true,
      });
    }
  };
}
