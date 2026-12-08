// bb's compact-viewport predicate, read from the same media query the host
// gates its split placement on (`@bb/shared-ui`'s use-compact-viewport: a
// window at or below 767px is compact, and bb's opener plainly navigates
// instead of splitting there). The plugin cannot import the host's hook, so it
// reads the identical query itself.
import { useSyncExternalStore } from "react";
import { COMPACT_VIEWPORT_QUERY } from "../views/thread-open";

const subscribe = (onChange: () => void): (() => void) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const query = window.matchMedia(COMPACT_VIEWPORT_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

const snapshot = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(COMPACT_VIEWPORT_QUERY).matches;

/** True when the window is at bb's compact breakpoint. */
export function useCompactViewport(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
