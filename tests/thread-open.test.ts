// The dot click's destination rule. A click asks the host to open the thread
// in a split pane beside the board, and the board must survive every answer.
// The three states where a split ask would replace the board are decisions
// this module makes BEFORE the host is asked, so they unit-test without a
// host: a compact viewport, bb's pane cap with a non-thread pane focused, and
// a host old enough that a one-pane window has no split root to grow.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BB_MAX_SPLIT_PANES,
  decideThreadOpen,
  parseHostVersion,
  type SplitPaneSnapshot,
} from "../views/thread-open.ts";

const pane = (threadId: string | null, isFocused = false): SplitPaneSnapshot => ({
  threadId,
  isFocused,
});

/** The state every dot click starts in below the ceiling: the board pane has
 *  focus (the click happened inside it) and the thread pane sits beside it. */
const BOARD_FOCUSED = [pane(null, true), pane("thr_open")];

/** A layout with `count` panes, the board focused and the rest threads. */
function panesAt(count: number, boardFocused = true): SplitPaneSnapshot[] {
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? pane(null, boardFocused) : pane(`thr_${i}`, false),
  );
}

test("parseHostVersion reads the shapes bb reports and rejects non-versions", () => {
  assert.deepEqual(parseHostVersion("0.51.0"), [0, 51, 0]);
  assert.deepEqual(parseHostVersion("v0.50.0"), [0, 50, 0]);
  // A prerelease or nightly build carries its release's renderer.
  assert.deepEqual(parseHostVersion("0.50.0-dev"), [0, 50, 0]);
  assert.deepEqual(parseHostVersion("0.50.0-nightly.20261101"), [0, 50, 0]);
  assert.deepEqual(parseHostVersion("0.50.0+build.7"), [0, 50, 0]);
  assert.equal(parseHostVersion("bogus"), null);
  assert.equal(parseHostVersion("0.5"), null);
  assert.equal(parseHostVersion(null), null);
});

test("a split layout below the ceiling opens a split", () => {
  assert.deepEqual(decideThreadOpen({ compact: false, panes: BOARD_FOCUSED, hostVersion: "0.51.0" }), {
    kind: "split",
  });
});

test("a compact viewport never asks: bb's opener would plainly navigate", () => {
  const decision = decideThreadOpen({ compact: true, panes: BOARD_FOCUSED, hostVersion: "0.51.0" });
  assert.equal(decision.kind, "blocked");
  if (decision.kind !== "blocked") return;
  assert.equal(decision.reason, "compact");
  assert.match(decision.notice, /narrow/i);
});

test("compact wins over every other state", () => {
  const decision = decideThreadOpen({
    compact: true,
    panes: panesAt(BB_MAX_SPLIT_PANES),
    hostVersion: "0.49.0",
  });
  assert.equal(decision.kind === "blocked" ? decision.reason : "split", "compact");
});

test("at the pane cap with the board focused, the ask would evict the board", () => {
  // bb's split placement replaces the FOCUSED pane at MAX_PANES; a dot click
  // focuses the board, so the host would replace the board itself.
  const decision = decideThreadOpen({
    compact: false,
    panes: panesAt(BB_MAX_SPLIT_PANES),
    hostVersion: "0.51.0",
  });
  assert.equal(decision.kind, "blocked");
  if (decision.kind !== "blocked") return;
  assert.equal(decision.reason, "pane-cap");
  assert.match(decision.notice, /pane/i);
});

test("at the cap with a thread pane focused, a split evicts that thread, not the board", () => {
  assert.deepEqual(
    decideThreadOpen({
      compact: false,
      panes: panesAt(BB_MAX_SPLIT_PANES, false),
      hostVersion: "0.51.0",
    }),
    { kind: "split" },
  );
});

test("one below the cap still splits", () => {
  assert.deepEqual(
    decideThreadOpen({
      compact: false,
      panes: panesAt(BB_MAX_SPLIT_PANES - 1),
      hostVersion: "0.51.0",
    }),
    { kind: "split" },
  );
});

test("a null layout on bb 0.50+ splits: the one-pane window already has a split root", () => {
  // Measured on the installed host: the plugin-facing layout view is null
  // below two panes, but the window's own split atom holds the board's pane,
  // so bb's opener splits it instead of navigating (Focus Board's
  // HOST_SINGLE_PANE_SPLIT_VERSION = 0.50.0 carries the probe).
  assert.deepEqual(decideThreadOpen({ compact: false, panes: null, hostVersion: "0.51.0" }), {
    kind: "split",
  });
});

test("a null layout on an older host never asks: there the ask is a plain navigation", () => {
  const decision = decideThreadOpen({ compact: false, panes: null, hostVersion: "0.49.0" });
  assert.equal(decision.kind, "blocked");
  if (decision.kind !== "blocked") return;
  assert.equal(decision.reason, "single-pane-host");
  assert.ok(decision.notice.length > 0);
});

test("an unread or unparsable host version keeps the ask (unknown is not old)", () => {
  assert.deepEqual(decideThreadOpen({ compact: false, panes: null, hostVersion: null }), {
    kind: "split",
  });
  assert.deepEqual(decideThreadOpen({ compact: false, panes: null, hostVersion: "not-a-version" }), {
    kind: "split",
  });
});

test("an older host with a real split still splits", () => {
  assert.deepEqual(
    decideThreadOpen({ compact: false, panes: BOARD_FOCUSED, hostVersion: "0.49.0" }),
    { kind: "split" },
  );
});

test("every blocked reason carries its own actionable notice", () => {
  const notices = new Set<string>();
  for (const input of [
    { compact: true, panes: BOARD_FOCUSED, hostVersion: "0.51.0" },
    { compact: false, panes: panesAt(BB_MAX_SPLIT_PANES), hostVersion: "0.51.0" },
    { compact: false, panes: null, hostVersion: "0.49.0" },
  ]) {
    const decision = decideThreadOpen(input);
    assert.equal(decision.kind, "blocked");
    if (decision.kind !== "blocked") continue;
    assert.ok(decision.notice.trim().length > 0);
    notices.add(decision.notice);
  }
  assert.equal(notices.size, 3);
});
