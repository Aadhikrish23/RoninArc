import { useEffect, useRef } from "react";
import { onRemoteChange, startRemoteChangeWatch } from "./remoteChanges";
import { host } from "../runtime/host";

/** Runs `callback` (load the data again, quietly) whenever a sync brought changes in from the cloud. */
export function useRemoteChange(callback: () => void) {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => onRemoteChange(() => latest.current()), []);
}

/** Keeps the watch running while the signed-in part of the app is on screen. */
export function useRemoteChangeWatch() {
  useEffect(() => (host.sync ? startRemoteChangeWatch() : undefined), []);
}
