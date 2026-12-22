import { useEffect } from "react";
import { AI_LAUNCH_EVENT } from "../features/library/context/LaunchContext";
import { eventBus } from "../shared/events/EventBus";

/**
 * Hina asked RoninArc to start a game (`--hina-launch=<gameId>`, see desktop/main.js). The game is started the way the
 * assistant starts one: through the Launch screen's own path, so the saved location and its checks, the question about an
 * unfamiliar program and play tracking all run as they do for the Launch button.
 * Mounted below the signed-in layout only, so a request that arrives before sign-in waits in the desktop until then.
 */
export default function HinaLaunchBridge() {
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.takeHinaLaunch) return;
    const start = (gameId: string | null | undefined) => {
      if (gameId) eventBus.publish(AI_LAUNCH_EVENT, { gameId });
    };
    const stop = api.onHinaLaunch?.(start);
    // Asked after the Launch screen has subscribed (this runs once it has, and the answer comes later still).
    void api.takeHinaLaunch().then(start).catch(() => undefined);
    return stop;
  }, []);
  return null;
}
