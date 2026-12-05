import type { ReactNode } from "react";

import { ChakraProvider, extendTheme } from "@chakra-ui/react";
import { HashRouter } from "react-router-dom";

import { AuthProvider } from "../../features/auth/context/AuthContext";
import { ProviderProvider } from "../../features/providers/context/ProviderContext";
import { LibraryProvider } from "../../features/library/context/LibraryContext";
import { CollectionProvider } from "../../features/collections/context/CollectionContext";
import { AIProvider } from "../../features/ai/context/AIContext";
import AppErrorBoundary from "../../shared/components/AppErrorBoundary";
import UpdateGate from "../../shared/components/UpdateGate";

// Chakra's defaults, except badges keep the case they're written in ("84% match", "In your library")
// instead of shouting in all caps.
const theme = extendTheme({
  shadows: { outline: "0 0 0 3px rgba(159, 122, 234, 0.6)" },
  styles: {
    global: {
      // One clear keyboard ring on everything focusable (links, cards, selects), not a faint border on a few.
      "a:focus-visible, button:focus-visible, select:focus-visible, [role=button]:focus-visible, [tabindex]:focus-visible": {
        outline: "2px solid #9f7aea",
        outlineOffset: "2px",
      },
    },
  },
  components: {
    Badge: { baseStyle: { textTransform: "none", letterSpacing: "normal" } },
    Input: { defaultProps: { focusBorderColor: "purple.400" } },
    Select: { defaultProps: { focusBorderColor: "purple.400" } },
    Textarea: { defaultProps: { focusBorderColor: "purple.400" } },
    NumberInput: { defaultProps: { focusBorderColor: "purple.400" } },
  },
});

interface Props {
  children: ReactNode;
}

export default function AppProviders({ children }: Props) {
  // Toasts at the bottom left: clear of the nav and username (top), the assistant button (bottom right) and centred page buttons like "Remove From Library".
  return (
    <ChakraProvider theme={theme} toastOptions={{ defaultOptions: { position: "bottom-left" } }}>
      <AppErrorBoundary>
      <AuthProvider>
        <ProviderProvider>
          <LibraryProvider>
            <CollectionProvider>
              <AIProvider>
                <HashRouter>{children}</HashRouter>
              </AIProvider>
            </CollectionProvider>
          </LibraryProvider>
        </ProviderProvider>
      </AuthProvider>
      </AppErrorBoundary>
      <UpdateGate />
    </ChakraProvider>
  );
}
