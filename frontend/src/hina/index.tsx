/* eslint-disable react-refresh/only-export-components */
/**
 * RoninArc's screens for Hina's shell (module contract, section 9): `nav`, `routes` and `createApiClient`, and
 * nothing imported from the shell. They are the standalone app's own screens; this file only says what is different
 * here (see shared/runtime/host.ts) and keeps the app's styles inside `#roninarc-root`.
 * Built by vite.plugin.config.ts; the standalone app (main.tsx) never imports this.
 */
import { ChakraProvider, Portal, type ColorModeProviderProps } from "@chakra-ui/react";
import { useEffect, useMemo, useState } from "react";

// The same font and base styles main.tsx loads, then what the standalone page gets from owning the document.
import "@fontsource-variable/archivo";
import "../index.css";
import "./hina.css";

import logo from "../../public/logo-mark.png?inline";
import ProtectedLayout from "../app/layouts/ProtectedLayout";
import AppState from "../app/providers/AppState";
import { theme } from "../app/providers/theme";
import NotFound from "../app/router/NotFound";
import { signedInRoutes } from "../app/router/signedInRoutes";
import { HostedAuthProvider } from "../features/auth/context/AuthContext";
import { setHostTransport } from "../shared/api/axiosInstance";
import AppErrorBoundary from "../shared/components/AppErrorBoundary";
import { configureHost } from "../shared/runtime/host";
import { Route, Routes } from "../shared/runtime/router";

interface ModuleApi {
  readonly baseUrl: string;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
}
interface ModuleScreenProps {
  readonly api: ModuleApi;
  readonly basePath: string;
}

/** Light or dark is RoninArc's own setting here, kept under its own name. */
const colorModeManager: ColorModeProviderProps["colorModeManager"] = {
  type: "localStorage",
  get: (initial) => (localStorage.getItem("roninarc.colorMode") as "light" | "dark" | null) ?? initial,
  set: (value) => localStorage.setItem("roninarc.colorMode", value),
};

/**
 * Chakra marks the colour mode on <html> and <body>. Its stylesheet needs the class and attribute, but the
 * `color-scheme` it sets on <html> would restyle the host's own controls: that is undone at once (the root has its
 * own, see hina.css). Everything else is put back when the screens close.
 */
function useRestoreDocument() {
  const [before] = useState(() => ({
    theme: document.documentElement.dataset.theme,
    scheme: document.documentElement.style.colorScheme,
    classes: document.body.className,
  }));
  useEffect(() => {
    const html = document.documentElement;
    const keepScheme = () => {
      if (html.style.colorScheme !== before.scheme) html.style.colorScheme = before.scheme;
      if (!html.getAttribute("style")) html.removeAttribute("style");
    };
    const watch = new MutationObserver(keepScheme);
    watch.observe(html, { attributes: true, attributeFilter: ["style"] });
    keepScheme();
    return () => {
      watch.disconnect();
      if (before.theme === undefined) delete html.dataset.theme;
      else html.dataset.theme = before.theme;
      keepScheme();
      document.body.classList.remove("chakra-ui-dark", "chakra-ui-light");
      if (!before.classes && !document.body.className) document.body.removeAttribute("class");
    };
  }, [before]);
}

function RoninArc({ api, basePath }: ModuleScreenProps) {
  useRestoreDocument();
  // Before any screen renders: what this installation has, and where its requests go.
  useMemo(() => {
    const desktop = typeof window !== "undefined" && window.electronAPI !== undefined;
    configureHost({
      basePath,
      ownServer: false,
      // RoninArc's own window on Hina has the desktop's features (its main process only answers this screen's path, never
      // another app's); in a browser, or in Hina's other windows, there is no desktop to ask.
      storeConnect: desktop,
      sync: false,
      thisPc: desktop,
      hinaLaunch: desktop && window.electronAPI?.takeHinaLaunch !== undefined,
      asset: () => logo,
      currentPath: () => window.location.pathname.slice(basePath.length) || "/",
      openPath: (path) => {
        window.history.pushState(null, "", `${basePath}${path}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      },
    });
    setHostTransport(api.baseUrl, api.fetch);
  }, [api, basePath]);

  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const rootRef = useMemo(() => ({ current: root }), [root]);

  return (
    // Everything the plugin draws stays in here, dialogs and toasts included, so its scoped styles reach them.
    <div id="roninarc-root" ref={setRoot}>
      {root && (
        <ChakraProvider
          theme={theme}
          resetCSS={false}
          disableGlobalStyle
          cssVarsRoot="#roninarc-root"
          colorModeManager={colorModeManager}
          toastOptions={{ defaultOptions: { position: "bottom-left" }, portalProps: { containerRef: rootRef } }}
        >
          {/* Portals opened inside this one (dialogs, drawers) are added to it, not to <body>. */}
          <Portal containerRef={rootRef}>
            <AppErrorBoundary>
              <AppState Auth={HostedAuthProvider}>
                <Routes>
                  <Route element={<ProtectedLayout />}>{signedInRoutes}</Route>
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </AppState>
            </AppErrorBoundary>
          </Portal>
        </ChakraProvider>
      )}
    </div>
  );
}

export const nav = [
  { label: "Home", path: "/" },
  { label: "Library", path: "/library" },
  { label: "Dashboard", path: "/dashboard" },
  { label: "Settings", path: "/settings" },
];

// One splat route: the app's own routes are matched below it, relative to where the shell mounted it.
export const routes = [{ path: "/*", Component: RoninArc }];

export function createApiClient(baseUrl: string, fetcher: ModuleApi["fetch"]): ModuleApi {
  return { baseUrl, fetch: fetcher };
}
