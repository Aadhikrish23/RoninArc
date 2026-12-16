import { Box } from "@chakra-ui/react";
import { Outlet, useLocation } from "react-router-dom";

import Navbar from "../../shared/components/Navbar";
import FirstLaunchModal from "../../features/settings/components/FirstLaunchModal";
import AddEmailPrompt from "../../features/auth/components/AddEmailPrompt";
import { AIAssistantLauncherProvider } from "../../features/ai/components/AIAssistantLauncher";
import { LaunchProvider } from "../../features/library/context/LaunchContext";
import ScrollToTop from "./ScrollToTop";
import { useRemoteChangeWatch } from "../../shared/sync/useRemoteChange";

export default function ProtectedLayout() {
  // Room under the page for the floating "Ask Ronin" button, so it never covers the last controls.
  const onHome = useLocation().pathname === "/";
  // What the phone changed reaches the open window: the lists load again by themselves.
  useRemoteChangeWatch();
  return (
    <LaunchProvider>
      <AIAssistantLauncherProvider>
        <ScrollToTop />
        <Navbar />
        <FirstLaunchModal />
        <AddEmailPrompt />
        <Box pb={onHome ? 0 : "88px"}>
          <Outlet />
        </Box>
      </AIAssistantLauncherProvider>
    </LaunchProvider>
  );
}
