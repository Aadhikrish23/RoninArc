import { Button, useColorModeValue } from "@chakra-ui/react";
import { SiEpicgames } from "react-icons/si";
import { FiRefreshCw } from "react-icons/fi";
import ProviderCard from "../../components/ProviderCard";
import { useResync } from "../../components/useResync";
import { host } from "../../../../shared/runtime/host";
import useEpic from "../hooks/useEpic";
import EpicConnectButton from "./EpicConnectButton";

export default function EpicProviderCard() {
  const { provider, connectionState, loading, disconnect, resync } = useEpic();
  const mutedButton = useColorModeValue("gray.600", "gray.400");
  const resyncAndSay = useResync(resync, "Epic Games");

  const isConnected = provider.connected && ["connected", "syncing", "disconnecting"].includes(connectionState);

  return (
    <ProviderCard
      title="Epic Games"
      icon={<SiEpicgames size={20} />}
      connected={provider.connected}
      connectionState={connectionState}
      displayName={provider.displayName}
      lastSync={provider.lastSync}
      importedGames={provider.importedGames}
      loading={loading}
    >
      {isConnected ? (
        <>
          <Button
            size="sm"
            variant="outline"
            leftIcon={<FiRefreshCw />}
            onClick={resyncAndSay}
            isLoading={connectionState === "syncing"}
            isDisabled={loading}
            loadingText="Syncing"
          >
            Resync library
          </Button>

          <Button
            size="sm"
            variant="ghost"
            color={mutedButton}
            onClick={disconnect}
            isLoading={connectionState === "disconnecting"}
            isDisabled={loading}
            loadingText="Disconnecting"
          >
            Disconnect
          </Button>
        </>
      ) : !host.storeConnect ? null : (
        <EpicConnectButton
          isLoading={loading || connectionState === "connecting"}
          loadingText={connectionState === "syncing" ? "Importing" : undefined}
        />
      )}
    </ProviderCard>
  );
}