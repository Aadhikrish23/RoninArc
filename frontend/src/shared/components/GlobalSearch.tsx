import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "../runtime/router";

import GameSearch from "../../features/library/components/GameSearch";
import { useGameSearch } from "../../features/library/hooks/useGameSearch";
import { useLibrary } from "../../features/library/hooks/useLibrary";
import type { GameSearchResult } from "../../features/library/types/library";

/**
 * The top-bar search: your library, your backlog and every game that can be added, from any page.
 * Suggestions drop down under the box; Enter opens the full results on the Library page. "/" focuses it.
 */
export default function GlobalSearch() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { addGame } = useLibrary();
  const { searchText, setSearchText, ownedResults, discoverResults, loading, error, searchedText, performSearch, clearSearch } = useGameSearch();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leaving the results page (or opening a game) empties the box so it never shows a stale query.
  useEffect(() => {
    if (pathname !== "/library") clearSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const onAdd = async (result: GameSearchResult) => {
    await addGame({
      igdbId: result.id,
      title: result.name,
      description: result.description ?? "",
      imageURL: result.imageURL,
      exePath: "",
      tags: result.genres,
      progressStatus: "plan",
    });
    await performSearch({ silent: true });
  };

  return (
    <GameSearch
      compact
      inputRef={input}
      searchText={searchText}
      onSearchChange={setSearchText}
      ownedResults={ownedResults}
      discoverResults={discoverResults}
      loading={loading}
      error={error}
      searchedText={searchedText}
      onAddGame={onAdd}
      onSearchSubmit={() => {
        const q = searchText.trim();
        if (q) navigate(`/library?search=${encodeURIComponent(q)}`);
      }}
    />
  );
}
