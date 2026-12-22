import { useToast } from "@chakra-ui/react";

/**
 * The Resync button. The library on screen updates by itself when the sync is done (see ProviderContext), so nothing is said
 * while it runs or when it works: only when it fails.
 */
export function useResync(resync: () => Promise<unknown>, store: string) {
  const toast = useToast();
  return async () => {
    try {
      await resync();
    } catch (error) {
      toast({
        title: `${store} resync failed`,
        description: error instanceof Error ? error.message : "Try again in a little while.",
        status: "error",
        duration: 6000,
        isClosable: true,
      });
    }
  };
}
