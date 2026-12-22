import type { ComponentType, ReactNode } from "react";

import { ProviderProvider } from "../../features/providers/context/ProviderContext";
import { LibraryProvider } from "../../features/library/context/LibraryContext";
import { CollectionProvider } from "../../features/collections/context/CollectionContext";
import { AIProvider } from "../../features/ai/context/AIContext";

/** The data every screen shares. `Auth` says who is signed in: the app's own session, or the host's. */
export default function AppState({ Auth, children }: { Auth: ComponentType<{ children: ReactNode }>; children: ReactNode }) {
  return (
    <Auth>
      <ProviderProvider>
        <LibraryProvider>
          <CollectionProvider>
            <AIProvider>{children}</AIProvider>
          </CollectionProvider>
        </LibraryProvider>
      </ProviderProvider>
    </Auth>
  );
}
