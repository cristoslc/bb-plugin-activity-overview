/**
 * Stand-in for `@get-bb/plugin-sdk/app`, used only by the screenshot/UAT
 * harness (vite aliases the SDK specifier to this module). The real app code
 * (app.tsx + views/) renders unmodified against simulated host data and a
 * controllable-RPC client.
 *
 * Styling here uses inline styles exclusively: dist/app.css is the plugin's
 * compiled Tailwind output and only contains classes the plugin's own source
 * uses, so utility classes invented here would silently not exist — the
 * exact failure mode the throbber UAT guards against.
 */
import { createRoot, type Root } from "react-dom/client";
import { useSyncExternalStore, type ComponentType } from "react";
import { SHAPE_DELAY_MS, SIM_DEMO_PROJECTS, SIM_DEMO_THREADS, SIM_PROJECTS, SIM_SHAPE, SIM_THREADS, simFlowPayload } from "./fixture";

/** ?sideDelay= — how long the sidebar data stalls in "loading" before ready. */
const SIDE_DELAY_MS = Math.max(
  0,
  Number(new URLSearchParams(window.location.search).get("sideDelay") ?? "0") || 0,
);

/** ?demo=1 — append the showcase projects/threads for the store media runs. */
const DEMO = new URLSearchParams(window.location.search).get("demo") === "1";
const SIDEBAR_PROJECTS = DEMO ? [...SIM_PROJECTS, ...SIM_DEMO_PROJECTS] : SIM_PROJECTS;
const SIDEBAR_THREADS = DEMO ? [...SIM_THREADS, ...SIM_DEMO_THREADS] : SIM_THREADS;

export const registeredNavPanel: {
  path?: string;
  component?: ComponentType<{ subPath?: string }>;
} = {};

export function definePluginApp(setup: (app: unknown) => void): unknown {
  setup({
    // Brand-icon registration (app.tsx's pulse icon): no host surface renders
    // icons in the harness, so accept and drop it.
    experimental_icons: {
      register: (_registration: { name: string; component: ComponentType }) => undefined,
    },
    slots: {
      navPanel: (config: { path: string; component: ComponentType<{ subPath?: string }> }) => {
        registeredNavPanel.path = config.path;
        registeredNavPanel.component = config.component;
      },
    },
  });
  return { id: "activity-overview-mock" };
}

let mockRoot: Root | null = null;
const rerender = () => {
  const Component = registeredNavPanel.component;
  const rootElement = document.getElementById("root");
  if (!Component || !rootElement) throw new Error("harness: panel/root missing");
  if (mockRoot === null) mockRoot = createRoot(rootElement);
  mockRoot.render(<Component subPath="" />);
};

/** Mount (once) the panel the app registered, as the host would — inside the host's data-bb-plugin scope, which the compiled tailwind selectors require. */
export function mountRegisteredPanel(): void {
  const rootElement = document.getElementById("root");
  if (!rootElement) throw new Error("harness: panel/root missing");
  let scope = rootElement.querySelector(":scope > [data-bb-plugin]");
  if (scope === null) {
    scope = document.createElement("div");
    scope.setAttribute("data-bb-plugin", "activity-overview");
    scope.style.cssText = "width:100%;height:100%";
    rootElement.replaceChildren(scope);
  }
  if (mockRoot === null) mockRoot = createRoot(scope);
  rerender();
}

/** Sidebar data: instantly ready, or stalled in "loading" for ?sideDelay=. */
let sideState: { status: string; ready: boolean } = { status: "ready", ready: true };
if (SIDE_DELAY_MS > 0) {
  sideState = { status: "loading", ready: false };
  setTimeout(() => {
    sideState = { status: "ready", ready: true };
    window.__profile?.mark("mock-sidebar-ready");
    rerender();
  }, SIDE_DELAY_MS);
}

export function experimental_useSidebarThreads(): unknown {
  return sideState.ready
    ? {
        status: "ready",
        threads: SIDEBAR_THREADS,
        projects: SIDEBAR_PROJECTS,
        experimental_archived: null,
      }
    : { status: "loading" };
}

export function useBbNavigate(): unknown {
  return {
    toThread: (threadId: string) => {
      // Record calls so the UAT can assert navigation actually fired with the
      // right thread id (the real host opens the thread; the harness cannot).
      const w = window as unknown as { __navCalls?: Array<{ toThread: string }> };
      (w.__navCalls ??= []).push({ toThread: threadId });
    },
    toPluginPanel: () => false,
  };
}

/**
 * The host's split layout, simulated. null below two panes, exactly like the
 * real `useSidebarSplitLayout` (which reports nothing until a split exists),
 * so the plugin's one-pane path is exercised by the harness too.
 */
interface MockPane {
  readonly paneId: string;
  readonly threadId: string | null;
  readonly isFocused: boolean;
}

const mockPanes: MockPane[] = [];
const paneListeners = new Set<() => void>();
let paneSnapshot: { panes: readonly MockPane[] } | null = null;

function publishPanes(): void {
  paneSnapshot = mockPanes.length >= 2 ? { panes: mockPanes.map((pane) => ({ ...pane })) } : null;
  for (const listener of paneListeners) listener();
}

function subscribePanes(onChange: () => void): () => void {
  paneListeners.add(onChange);
  return () => paneListeners.delete(onChange);
}

export function useSidebarSplitLayout(): unknown {
  return useSyncExternalStore(subscribePanes, () => paneSnapshot, () => null);
}

/** Paint the second pane the host would create, beside the board. */
function paintSimulatedPane(threadId: string): void {
  let pane = document.querySelector('[data-split-pane-id="pane-2"]');
  if (pane === null) {
    pane = document.createElement("section");
    pane.setAttribute("data-split-pane-id", "pane-2");
    pane.style.cssText =
      "position:fixed;top:0;right:0;bottom:0;width:44%;z-index:60;padding:12px;" +
      "background:#111;color:#eee;font:12px/1.5 system-ui;border-left:1px solid #333";
    document.body.append(pane);
  }
  pane.setAttribute("data-thread-id", threadId);
  pane.textContent = `thread pane · ${threadId}`;
}

/**
 * The split-aware opener. Records the request (the UAT asserts `split: true`
 * and the thread id) and, like the host, shows the thread in a pane BESIDE
 * the still-mounted board — the property this change exists to guarantee.
 */
export function experimental_useSidebarThreadActions(): {
  open: (threadId: string, options?: { split?: boolean }) => void;
} {
  return actionsRef;
}

const actionsRef = {
  open(threadId: string, options?: { split?: boolean }): void {
    const w = window as unknown as {
      __splitCalls?: Array<{ threadId: string; split: boolean }>;
      __navCalls?: Array<{ toThread: string }>;
    };
    (w.__splitCalls ??= []).push({ threadId, split: options?.split === true });
    if (options?.split !== true) {
      // A plain open is bb's whole-view navigation; record it so a suite can
      // prove the plugin never asks for that.
      (w.__navCalls ??= []).push({ toThread: threadId });
      return;
    }
    mockPanes.splice(
      0,
      mockPanes.length,
      { paneId: "pane-1", threadId: null, isFocused: false },
      { paneId: "pane-2", threadId, isFocused: true },
    );
    publishPanes();
    paintSimulatedPane(threadId);
  },
};

/**
 * One stable client across renders (the real host's client is stable; a
 * per-render object feeds set-of-deps effect loops). The `shape` call stalls
 * for `?shapeDelay=` milliseconds before resolving the fixture — the lever
 * the throbber UAT pulls to open a loading window it can assert inside.
 *
 * `pulse` and `threadCard` answer the hover-card and burn-rate features: the
 * fixture's threads burn at distinct rates so a UAT can assert that a busier
 * dot pulses faster, and each thread quotes a real-looking end-of-thread line.
 */
const MOCK_RATES: Record<string, number> = {
  thr_running: 10, // the hot thread: 10 tok/s → the fast floor (220ms)
  thr_running_slow: 1, // exactly 10× slower → the base period (2200ms)
  thr_error: 0, // not working, but a measured zero is still reported
  thr_idle: 0, // measured zero
};

const MOCK_SNIPPETS: Record<string, { role: "user" | "assistant"; text: string } | null> = {
  thr_running: { role: "assistant", text: "Reworked the export path and the three tests that pinned the old shape." },
  thr_running_slow: { role: "user", text: "Check the migration notes before we cut the next prerelease." },
  thr_error: { role: "assistant", text: "The importer test fails only on a cold cache; tracing the setup order now." },
  // A thread with no usable history: the card must say so, not invent one.
  thr_idle: null,
};

const rpcClient = {
  call: async (method: string, args: unknown): Promise<unknown> => {
    if (method === "hostVersion") {
      // The installed host the split rule is measured against (0.50+ splits
      // a one-pane window). A suite can force an old host with `?hostVersion=`.
      const forced = new URLSearchParams(window.location.search).get("hostVersion");
      return { version: forced ?? "0.51.0" };
    }
    if (method === "pulse") {
      return { rates: MOCK_RATES, generatedAt: Date.now() };
    }
    if (method === "threadCard") {
      const threadId = (args as { threadId?: string }).threadId ?? "";
      return { threadId, snippet: MOCK_SNIPPETS[threadId] ?? null };
    }
    if (method === "flow") {
      // The swimlane token-flow view's read. A fixed fixture so the suite's
      // lane/lane-scroll/z-order assertions are deterministic (?flowShape=1
      // appends the river-shape fixture's two projects).
      return { ...simFlowPayload(), generatedAt: Date.now() };
    }
    if (method !== "shape") throw new Error(`mock rpc: unknown method ${method}`);
    if (SHAPE_DELAY_MS > 0) await new Promise((resolve) => setTimeout(resolve, SHAPE_DELAY_MS));
    window.__profile?.mark("mock-shape-resolved");
    return SIM_SHAPE;
  },
};

export function useRpc<T>(): T {
  return rpcClient as unknown as T;
}

/** The plugin subscribes to SHAPE_CHANGED pushes; the mock never pushes. */
export function useRealtime(_event: string, _callback: (payload: never) => void): void {
  // No-op: subscriptions are accepted and dropped, like the host's socket.
}