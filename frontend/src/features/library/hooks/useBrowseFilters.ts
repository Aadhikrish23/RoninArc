import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "../../../shared/runtime/router";
import { useAuth } from "../../auth/context/AuthContext";
import { BUILT_IN_VIEWS, EMPTY_FILTERS, STATUS_OPTIONS, readFilters, type Filters } from "../utils/libraryFilters";

export interface SavedView {
  name: string;
  filters: Filters;
}

const read = (key: string): unknown => {
  try {
    const raw = localStorage.getItem(`roninarc.${key}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(`roninarc.${key}`, JSON.stringify(value));
  } catch {
    // storage unavailable (private window): just don't remember
  }
};

/** What the status list before these filters had remembered. */
const oldStatusChoice = (): unknown => {
  try {
    return localStorage.getItem("roninarc.browse.progress");
  } catch {
    return null;
  }
};

const readViews = (stored: unknown): SavedView[] =>
  (Array.isArray(stored) ? stored : [])
    .filter((v): v is { name: string; filters: unknown } => typeof v?.name === "string")
    .map((v) => ({ name: v.name, filters: readFilters(v.filters) }));

/** The All games filters and your saved views, kept in this browser for each account. */
export function useBrowseFilters() {
  const { user } = useAuth();
  const account = user?.email || user?.name || "";
  const filtersKey = `browse.filters.${account}`;
  const viewsKey = `browse.views.${account}`;

  // Home and the Dashboard link here with ?status=plan and the like. The link decides what you see on arrival only:
  // coming Back to it keeps what you changed since.
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const linked = (location.state as { linkApplied?: boolean } | null)?.linkApplied ? null : params.get("status");

  const [filters, setFilters] = useState<Filters>(() => {
    if (linked) return readFilters({ status: [linked] });
    const stored = read(filtersKey);
    if (stored) return readFilters(stored);
    const old = oldStatusChoice();
    return STATUS_OPTIONS.some((o) => o.value === old) ? readFilters({ status: [old] }) : EMPTY_FILTERS;
  });
  const [views, setViews] = useState<SavedView[]>(() => readViews(read(viewsKey)));

  useEffect(() => write(filtersKey, filters), [filtersKey, filters]);
  useEffect(() => {
    if (linked) setParams(params, { replace: true, state: { linkApplied: true } });
  }, [linked, params, setParams]);

  const keepViews = (next: SavedView[]) => {
    setViews(next);
    write(viewsKey, next);
  };

  return {
    filters,
    setFilters,
    views,
    /** Saves the filters under a name, replacing your view of that name. Returns why not, if it can't. */
    saveView(name: string, saved: Filters): string | null {
      const wanted = name.trim();
      if (!wanted) return "Give the view a name.";
      const same = (other: string) => other.toLowerCase() === wanted.toLowerCase();
      if (BUILT_IN_VIEWS.some((v) => same(v.name))) return "That name is taken by a built-in view.";
      keepViews([...views.filter((v) => !same(v.name)), { name: wanted, filters: saved }]);
      return null;
    },
    deleteView: (name: string) => keepViews(views.filter((v) => v.name !== name)),
  };
}
