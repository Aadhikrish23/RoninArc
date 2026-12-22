import { Box } from "@chakra-ui/react";
import { Outlet, useLocation } from "../../shared/runtime/router";

import Navbar from "../../shared/components/Navbar";
import FirstLaunchModal from "../../features/settings/components/FirstLaunchModal";
import AddEmailPrompt from "../../features/auth/components/AddEmailPrompt";
import { AIAssistantLauncherProvider } from "../../features/ai/components/AIAssistantLauncher";
import { LaunchProvider } from "../../features/library/context/LaunchContext";
import ScanGamesHost from "../../features/library/components/ScanGamesHost";
import ScrollToTop from "./ScrollToTop";
import { useKeyboardShortcuts } from "../../shared/hooks/useKeyboardShortcuts";
import ShortcutsHelp from "../../shared/components/ShortcutsHelp";
import { useRemoteChangeWatch } from "../../shared/sync/useRemoteChange";
import { host } from "../../shared/runtime/host";
import HinaLaunchBridge from "../../hina/HinaLaunchBridge";

export default function ProtectedLayout() {
  // Room under the page for the floating "Ask Ronin" button, so it never covers the last controls.
  const onHome = useLocation().pathname === "/";
  // What the phone changed reaches the open window: the lists load again by themselves.
  useRemoteChangeWatch();
  const { helpOpen, closeHelp } = useKeyboardShortcuts();
  return (
    <LaunchProvider>
      <AIAssistantLauncherProvider>
        <ScrollToTop />
        <Navbar />
        {host.storeConnect && <FirstLaunchModal />}
        <ScanGamesHost />
        {host.hinaLaunch && <HinaLaunchBridge />}
        {host.ownServer && <AddEmailPrompt />}
        <ShortcutsHelp isOpen={helpOpen} onClose={closeHelp} />
        <Box pb={onHome ? 0 : "88px"}>
          <Outlet />
        </Box>
      </AIAssistantLauncherProvider>
    </LaunchProvider>
  );
}
