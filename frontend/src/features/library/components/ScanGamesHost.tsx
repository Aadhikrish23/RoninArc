import { useEffect, useState } from "react";
import { eventBus } from "../../../shared/events/EventBus";
import { canLaunchGames } from "../../../shared/utils/runtime";
import { OPEN_SCAN_EVENT } from "../utils/scanEvents";
import FindGamesDialog from "./FindGamesDialog";

/** The one "Find games on this PC" popup, kept above the pages so a store sync outlives the popup and the page. */
export default function ScanGamesHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => eventBus.subscribe(OPEN_SCAN_EVENT, () => setOpen(true)), []);
  if (!canLaunchGames()) return null;
  return <FindGamesDialog isOpen={open} onClose={() => setOpen(false)} />;
}
