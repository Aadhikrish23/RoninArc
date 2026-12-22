import { useEffect, useRef, useState } from "react";
import { useNavigate } from "../runtime/router";

/** The shortcut list shown in the help panel. "/" itself is handled by the navbar search box. */
export const SHORTCUTS: { keys: string; does: string }[] = [
  { keys: "/", does: "Search games" },
  { keys: "g then h", does: "Go to Home" },
  { keys: "g then l", does: "Go to Library" },
  { keys: "?", does: "Show this help" },
  { keys: "Esc", does: "Close this help" },
];

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/** App-wide keyboard shortcuts. Ignored while typing or with Ctrl/Alt/Meta held. Mount once in the app shell. */
export function useKeyboardShortcuts() {
  const navigate = useNavigate();
  const [helpOpen, setHelpOpen] = useState(false);
  const gAt = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      // Leave Chakra dialogs (e.g. Esc handling, other forms) alone except for our own help key.
      if (e.key === "?") { e.preventDefault(); setHelpOpen((o) => !o); return; }
      if (document.querySelector('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      if (k === "g") { gAt.current = Date.now(); return; }
      if ((k === "h" || k === "l") && Date.now() - gAt.current < 1500) {
        gAt.current = 0;
        e.preventDefault();
        navigate(k === "h" ? "/" : "/library");
        return;
      }
      gAt.current = 0;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  return { helpOpen, closeHelp: () => setHelpOpen(false) };
}
