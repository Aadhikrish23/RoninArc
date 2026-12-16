import api from "../api/axiosInstance";
import { eventBus } from "../events/EventBus";
import { isElectron } from "../utils/runtime";
import { signedInStore } from "../utils/sessionStore";

/**
 * The desktop app's data changes behind the window's back: the backend syncs with RoninArc Cloud in the background, and a game changed on the
 * phone is written into the PC's database during a sync round. The backend counts those writes (`GET /sync/changes` -> `seq`); this module
 * asks for the number every few seconds while the window is in view, and when it moves it announces ONE signal: a `roninarc:remote-change`
 * event on `window` (for `useRemoteChange`), and the app's own "updated" events that every list already listens to (`library.updated` ...,
 * the ones the assistant sends after it changes something), so each screen loads its data again quietly, where it is.
 *
 * It only polls when the PC syncs with a cloud account. Without a cloud in the build (or on a backend that has no such route) it stops
 * for good; for an account that is not linked yet it looks again only every half minute (an account links itself a little after sign-up).
 */

export const REMOTE_CHANGE_EVENT = "roninarc:remote-change";

const POLL_MS = 5_000;
const UNLINKED_POLL_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;
/** A round started by the window gaining focus takes a moment: look again once it has had it. */
const AFTER_SOON_MS = 2_500;
/** The backend allows one such round every 15 s; asking more often only makes noise. */
const SOON_GAP_MS = 15_000;

// What every list reloads on (also published by the assistant's actions and the page's own edits).
const SCREEN_EVENTS = ["library.updated", "collection.updated", "review.updated", "notes.updated", "dashboard.updated"] as const;

interface ChangesAnswer {
  available: boolean;
  linked: boolean;
  seq: number;
  at: string | null;
}

/** Tells every screen that the data on the PC changed under it. */
export function announceRemoteChange(seq?: number) {
  window.dispatchEvent(new CustomEvent(REMOTE_CHANGE_EVENT, { detail: { seq } }));
  for (const event of SCREEN_EVENTS) eventBus.publish(event);
}

/** Calls `callback` whenever a sync brought changes in. Returns the way to stop. */
export function onRemoteChange(callback: () => void): () => void {
  window.addEventListener(REMOTE_CHANGE_EVENT, callback);
  return () => window.removeEventListener(REMOTE_CHANGE_EVENT, callback);
}

/** Starts watching. Returns the function that stops it (and removes every listener and timer). */
export function startRemoteChangeWatch(): () => void {
  let stopped = false;
  let finished = false; // this backend has nothing to watch: never ask again
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let lastSeq: number | null = null;
  let linked = false;
  // The account was seen not linked: what its first sync brings in (a library coming down from the cloud) is news, not a baseline.
  let sawUnlinked = false;
  let failures = 0;
  let lastSoonAt = 0;

  const visible = () => document.visibilityState !== "hidden";
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (ms: number) => {
    clear();
    if (stopped || finished || !visible()) return;
    timer = setTimeout(() => void poll(), ms);
  };

  async function poll() {
    clear();
    if (stopped || finished || busy || !visible() || !signedInStore()) return;
    busy = true;
    try {
      const { data } = await api.get<ChangesAnswer>("sync/changes");
      failures = 0;
      linked = data.available && data.linked;
      if (!data.available) {
        finished = true;
        return;
      }
      if (!linked) {
        lastSeq = null;
        sawUnlinked = true;
      } else if (lastSeq === null) {
        lastSeq = data.seq; // where it stands now: only what changes after this is news
        if (sawUnlinked && data.seq > 0 && !stopped) announceRemoteChange(data.seq);
        sawUnlinked = false;
      } else if (data.seq !== lastSeq) {
        lastSeq = data.seq;
        if (!stopped) announceRemoteChange(data.seq);
      }
    } catch (error: unknown) {
      const status = (error as { response?: { status?: number } })?.response?.status;
      // A backend without the route (the cloud itself, an older app): nothing to watch.
      if (status === 404) finished = true;
      else failures++;
    } finally {
      busy = false;
    }
    if (stopped || finished) return;
    schedule(failures > 0 ? Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS) : linked ? POLL_MS : UNLINKED_POLL_MS);
  }

  /** The window came back into view: ask the backend for a sync round (the desktop app only), and look at once. */
  function onWake() {
    if (stopped || finished || !visible()) return;
    void poll();
    const now = Date.now();
    if (isElectron() && linked && now - lastSoonAt >= SOON_GAP_MS && signedInStore()) {
      lastSoonAt = now;
      api
        .post<{ started: boolean }>("sync/soon")
        .then(({ data }) => {
          if (data.started && !stopped && !finished) {
            // Once, after the round has had a moment; the regular poll carries on from there.
            clear();
            timer = setTimeout(() => void poll(), AFTER_SOON_MS);
          }
        })
        .catch(() => undefined);
    }
  }

  const onVisibility = () => (visible() ? onWake() : clear());

  window.addEventListener("focus", onWake);
  document.addEventListener("visibilitychange", onVisibility);
  void poll();

  return () => {
    stopped = true;
    clear();
    window.removeEventListener("focus", onWake);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
