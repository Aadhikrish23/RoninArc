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
      500: "#d62a26", 600: "#c02420", 700: "#a02320", 800: "#781c1a", 900: "#4f1211",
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
      // People who ask their system for less motion get none of the app's own transitions or animations.
      "@media (prefers-reduced-motion: reduce)": {
        "*, *::before, *::after": { animationDuration: "0.01ms !important", animationIterationCount: "1 !important", transitionDuration: "0.01ms !important" },
      },
      "a:focus-visible, button:focus-visible, select:focus-visible, [role=button]:focus-visible, [tabindex]:focus-visible": {
        outline: "2px solid #ff5c55",
        outlineOffset: "2px",
      },
    },
  },
  components: {
    // A press gives a little: the button dips, then springs back.
    Button: {
      baseStyle: { transition: "transform .12s cubic-bezier(.2,.8,.2,1), background-color .15s", _active: { transform: "scale(.97)" } },
      sizes: { sm: { h: 9, minW: 9, fontSize: "sm", px: 3.5 } },
      // Filled red buttons look the same in both themes: Chakra's dark mode would otherwise turn them salmon with dark text.
      variants: {
        solid: (props: { colorScheme: string }) =>
          props.colorScheme === "purple"
            ? { bg: "purple.500", color: "white", _hover: { bg: "purple.600", _disabled: { bg: "purple.500" } }, _active: { bg: "purple.700" } }
            : props.colorScheme === "red"
              ? { bg: "red.600", color: "white", _hover: { bg: "red.700", _disabled: { bg: "red.600" } }, _active: { bg: "red.800" } }
              : {},
      },
    },
    // Dialogs and toasts carry the product's mark: a red top edge, the app's own surface, a thin line.
    Modal: {
      baseStyle: {
        dialog: { bg: "surface", color: "ink", borderWidth: "1px", borderColor: "line", borderTopWidth: "3px", borderTopColor: "purple.500", borderRadius: "md" },
        header: { fontWeight: 800, letterSpacing: "-0.01em" },
      },
    },
    Alert: {
      variants: {
        solid: (props: { status: string }) => {
          const edge: Record<string, string> = { success: "#3f9d6a", error: "#d62a26", warning: "#d6a93a", info: "#5b8bd6", loading: "#8d9096" };
          return {
            container: { bg: "surface", color: "ink", borderWidth: "1px", borderColor: "line", borderTopWidth: "3px", borderTopColor: edge[props.status] ?? "#8d9096", borderRadius: "md", boxShadow: "xl" },
            icon: { color: edge[props.status] ?? "#8d9096" },
          };
        },
      },
    },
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
