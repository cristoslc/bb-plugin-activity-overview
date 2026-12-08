// Where a dot click sends its thread, decided before the host is asked.
//
// The board is a place to read the whole roster, so a click must never cost
// the operator the board. bb's split-aware opener
// (`experimental_useSidebarThreadActions().open(threadId, { split: true })`)
// is the one path that puts the thread BESIDE the board: it splits the
// window's right edge, focuses a pane already showing the thread, and only
// replaces the focused pane at bb's pane cap. Three states make that call the
// wrong one, and this module answers them without a host, so the click's whole
// decision is unit-tested:
//
// - a compact viewport: bb's opener gates its split on `isCompact` and
//   plainly navigates there, which replaces the board's pane. Nothing the
//   plugin can ask for splits a compact window, so the click stops.
// - the pane cap with a non-thread pane focused: the placement rule replaces
//   the FOCUSED pane, and a click inside the board makes the board focused,
//   so the ask would delete the surface the operator is reading (Focus
//   Board's lib/split-pane-cap.ts measured this on the installed host). A
//   thread pane focused at the cap is harmless: that thread pane is the one
//   evicted, the board keeps its slot.
// - a host older than 0.50 with no split yet: there the window has no split
//   root to grow, so the same ask falls back to a plain navigation and
//   replaces the board. 0.50 is Focus Board's measured floor for a one-pane
//   window that splits (HOST_SINGLE_PANE_SPLIT_VERSION); a version that
//   cannot be read is NOT old, so the ask stays.
//
// A blocked click never navigates: the board stays exactly where it was and
// the caller shows the notice, so the operator learns why the click did
// nothing instead of losing the board and wondering where it went.
//
// Pure module: no host, no SDK, no React.

/** bb's split-layout ceiling (bb's own MAX_PANES in lib/split-layout/ops.ts). */
export const BB_MAX_SPLIT_PANES = 8;

/** bb's compact breakpoint, the predicate its opener gates splits on
 *  (`@bb/shared-ui`'s use-compact-viewport). */
export const COMPACT_VIEWPORT_QUERY = "(max-width: 767px)";

/** The bb release whose one-pane window already carries a split root. */
export const HOST_SINGLE_PANE_SPLIT_VERSION = "0.50.0";

/** The slice of a host pane this rule reads (the SDK's PluginSidebarSplitPane). */
export interface SplitPaneSnapshot {
  /** The thread this pane shows, or null for non-thread content (the board). */
  readonly threadId: string | null;
  readonly isFocused: boolean;
}

export interface ThreadOpenInput {
  /** Is the window at bb's compact breakpoint (and therefore unsplittable)? */
  readonly compact: boolean;
  /** The host's split layout, or null when it reports fewer than two panes
   *  (one pane, no split yet) or a compact viewport. */
  readonly panes: readonly SplitPaneSnapshot[] | null;
  /** bb's running version, or null while it is unread. */
  readonly hostVersion: string | null;
}

/** Why a click did not ask the host for a pane. */
export type ThreadOpenBlockedReason = "compact" | "pane-cap" | "single-pane-host";

export type ThreadOpenDecision =
  | { readonly kind: "split" }
  | {
      readonly kind: "blocked";
      readonly reason: ThreadOpenBlockedReason;
      /** One line for the operator, shown in the panel's notice. */
      readonly notice: string;
    };

const NOTICES: Record<ThreadOpenBlockedReason, string> = {
  compact: "This window is too narrow to split. Open the thread from the thread list.",
  "pane-cap": `All ${BB_MAX_SPLIT_PANES} panes are in use. Close a pane, then click the dot again.`,
  "single-pane-host": "This bb version cannot split from a single pane. Open the thread from the thread list.",
};

const blocked = (reason: ThreadOpenBlockedReason): ThreadOpenDecision => ({
  kind: "blocked",
  reason,
  notice: NOTICES[reason],
});

/**
 * Parse a host version into its numeric triple, or null when it is not one.
 * Accepts what bb reports (`0.51.0`, `v0.50.0`, `0.50.0-dev`,
 * `0.50.0-nightly.20261101`, `0.50.0+build.7`); a suffix never decides the
 * comparison, because a prerelease of 0.50.0 carries 0.50.0's renderer.
 */
export function parseHostVersion(raw: string | null): [number, number, number] | null {
  if (raw === null) return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)/u.exec(raw.trim());
  if (match === null) return null;
  const triple = match.slice(1, 4).map(Number);
  if (!triple.every((part) => Number.isSafeInteger(part))) return null;
  return [triple[0]!, triple[1]!, triple[2]!];
}

/** True when `version` is at or above `floor`, both as numeric triples. */
function atLeast(version: [number, number, number], floor: [number, number, number]): boolean {
  for (let i = 0; i < 3; i += 1) {
    const mine = version[i] ?? 0;
    const theirs = floor[i] ?? 0;
    if (mine !== theirs) return mine > theirs;
  }
  return true;
}

/**
 * What a dot click should do: ask the host for a split pane, or stop and say
 * why. The checks run in the order that keeps the cheapest explanation first:
 * a compact window can never split whatever else is true, and the pane cap
 * only matters for hosts that can split at all.
 */
export function decideThreadOpen(input: ThreadOpenInput): ThreadOpenDecision {
  const { compact, panes, hostVersion } = input;
  if (compact) return blocked("compact");
  if (panes !== null && panes.length >= BB_MAX_SPLIT_PANES) {
    const focused = panes.find((pane) => pane.isFocused);
    // A missing focused pane is not evidence of an eviction; only a focused
    // non-thread pane (the board) makes the host's replace fatal.
    if (focused !== undefined && focused.threadId === null) return blocked("pane-cap");
  }
  if (panes === null) {
    const version = parseHostVersion(hostVersion);
    const floor = parseHostVersion(HOST_SINGLE_PANE_SPLIT_VERSION)!;
    if (version !== null && !atLeast(version, floor)) return blocked("single-pane-host");
  }
  return { kind: "split" };
}
