import type { ReactNode } from "react";

import { ChakraProvider } from "@chakra-ui/react";
import { HashRouter } from "react-router-dom";

import { AuthProvider } from "../../features/auth/context/AuthContext";
import AppErrorBoundary from "../../shared/components/AppErrorBoundary";
import UpdateGate from "../../shared/components/UpdateGate";
import AppState from "./AppState";
import { theme } from "./theme";

interface Props {
  children: ReactNode;
}

export default function AppProviders({ children }: Props) {
  // Toasts at the bottom left: clear of the nav and username (top), the assistant button (bottom right) and centred page buttons like "Remove From Library".
  return (
    <ChakraProvider theme={theme} toastOptions={{ defaultOptions: { position: "bottom-left" } }}>
      <AppErrorBoundary>
      <AppState Auth={AuthProvider}>
        <HashRouter>{children}</HashRouter>
      </AppState>
      </AppErrorBoundary>
      <UpdateGate />
    </ChakraProvider>
  );
}
