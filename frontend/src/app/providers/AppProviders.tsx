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
  config: { initialColorMode: "dark", useSystemColorMode: false },
  fonts: {
    heading: `"Archivo Variable", "Segoe UI", system-ui, sans-serif`,
    body: `"Archivo Variable", "Segoe UI", system-ui, sans-serif`,
  },
  // The app's accent is the logo's red arc. Chakra's "purple" scale is re-pointed at it so every
  // existing purple.* usage follows the new identity without touching each component.
  colors: {
    purple: {
      50: "#fdecec", 100: "#fad0cf", 200: "#f5a3a1", 300: "#f1706c", 400: "#ee504b",
      500: "#e5322d", 600: "#c82a26", 700: "#a02320", 800: "#781c1a", 900: "#4f1211",
    },
    // Warm charcoal instead of Chakra's blue-ish grays.
    gray: {
      50: "#f6f5f2", 100: "#ebe9e4", 200: "#d9d6cf", 300: "#bcb8af", 400: "#928e86",
      500: "#6e6b65", 600: "#4f4d49", 700: "#3a3a3c", 800: "#262628", 900: "#1b1b1c",
    },
  },
  // Colours that change with the theme. Components use these instead of hard-coded dark values.
  semanticTokens: {
    colors: {
      surface: { default: "#fbfaf7", _dark: "#131314" },
      "surface.deep": { default: "#efece5", _dark: "#0e0e10" },
      line: { default: "blackAlpha.200", _dark: "whiteAlpha.200" },
      ink: { default: "gray.900", _dark: "white" },
      "ink.mute": { default: "gray.600", _dark: "gray.400" },
      hover: { default: "blackAlpha.100", _dark: "whiteAlpha.100" },
    },
  },
  shadows: { outline: "0 0 0 3px rgba(229, 50, 45, 0.55)" },
  styles: {
    global: {
      body: { bg: "surface", color: "ink" },
      "a:focus-visible, button:focus-visible, select:focus-visible, [role=button]:focus-visible, [tabindex]:focus-visible": {
        outline: "2px solid #ff5c55",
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
