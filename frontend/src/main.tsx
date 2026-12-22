import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/archivo";
import "./index.css";

import App from "./App";
import AppProviders from "./app/providers/AppProviders";
import { installErrorMonitoring } from "./shared/logging/clientLogger";
import { configureHost } from "./shared/runtime/host";

// RoninArc on Hina: the same screens, but the library is Hina's. There is no sign-in or cloud sync of RoninArc's own here;
// main.js gives this window the address of a forwarder that sends every request to Hina's module (desktop/services/hinaProxy.js).
if (window.electronAPI?.hinaScreen) {
  configureHost({ ownServer: false, sync: false, hinaLaunch: window.electronAPI.takeHinaLaunch !== undefined, hinaAccount: window.electronAPI.hinaLogOut !== undefined });
}

installErrorMonitoring();

createRoot(
  document.getElementById("root")!
).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>
);