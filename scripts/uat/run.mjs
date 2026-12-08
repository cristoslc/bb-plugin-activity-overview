/**
 * Headless UAT runner: drives YAML suites from tests/manual/ against the real
 * app in the screenshot harness (vite + puppeteer-core on the system Chrome).
 * Machine-executable counterpart to the operator-assisted UAT protocol — the
 * state machine, evidence capture, and report format follow
 * `~/.agents/agents-md-detail/operator-assisted-e2e.md`.
 *
 * Usage:
 *   npm run uat -- tests/manual/uat-flow-throbber.yaml   # one suite
 *   npm run uat                                          # every suite
 *
 * One-time browser setup: the runner uses the system Chrome, so nothing is
 * downloaded. Set CHROME_PATH if Chrome is not in the default place.
 */
import { mkdir, access, readFile, readdir, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { parse } from "yaml";
import { startHarness } from "./harness.mjs";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const repo = fileURLToPath(new URL("../..", import.meta.url));
const REPORT_DIR = `${repo}/docs/uat/`;
const SPINNER_SELECTOR = 'span[style*="attn-spin"]';
const WATCH_SELECTORS = [SPINNER_SELECTOR];

const suites = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const suiteFiles =
  suites.length > 0
    ? suites.map((s) => (s.startsWith("/") ? s : `${repo}/${s}`))
    : (await readdir(`${repo}/tests/manual`))
        .filter((name) => name.endsWith(".yaml"))
        .sort()
        .map((name) => `${repo}/tests/manual/${name}`);

/**
 * The viewport a suite runs at: the shared desktop default (the runner's
 * launch viewport), or a suite-declared override — phone suites set
 * `viewport: {width: 390, height: 844}` (the screenshot automation's phone
 * viewport) at the suite level. A case may override it per-case with the same
 * shape; overrides are applied at page/case start, before the first step.
 */
/**
 * The floating chrome's coherence probe, run in the page. Checks, per the
 * phone-viewport contract:
 *
 * 1. every floating chrome box (tab bar, legend, filters card, zoom controls)
 *    sits fully inside the panel — nothing cropped by the viewport;
 * 2. no two chrome bands overlap — the narrow stacked column keeps the
 *    legend, filters card, and zoom row apart; the desktop floating bands
 *    never cover one another;
 * 3. each required element (`params.reachable` selectors) is fully inside the
 *    viewport AND hit-testable at its center (a chrome overlay painting over
 *    it or dragging it off-screen makes the control unusable whatever the
 *    geometry says);
 * 4. `params.unitsClear !== false`: at the fitted view no layout mark
 *    (`[data-attn-mark]`, `[data-attn-region]`) intersects a chrome band —
 *    the chrome-free fit box really reserved the band.
 *
 * The probe reads paint geometry, not React state, so it tracks what the
 * operator can actually reach; pointer-events-none chrome is not exempted
 * from the overlap or intersection checks (the throbber suite's probe is the
 * precedent: elementFromPoint is blind to pointer-events:none overlays).
 */
async function assertChromeLayout(page, evidenceDir, slug, params = {}) {
  const outcome = await page.evaluate((params) => {
    const checks = [];
    const add = (name, ok, detail) => checks.push({ name, ok, detail });
    const panel = document.querySelector("[data-bb-plugin]");
    const panelRect = panel?.getBoundingClientRect();
    if (panelRect === undefined) {
      return { pass: false, checks, detail: "no [data-bb-plugin] scope mounted" };
    }
    const chromeEls = [
      ...document.querySelectorAll(
        "[data-attn-tabbar], [data-attn-legend], [data-attn-filters], [data-attn-zoom-controls]",
      ),
    ];
    if (chromeEls.length === 0) {
      return { pass: false, checks: [{ name: "chrome present", ok: false }], detail: "no floating chrome bands found" };
    }
    const boxOf = (el) => {
      const r = el.getBoundingClientRect();
      return {
        id:
          el.getAttribute("data-attn-tabbar") !== null ? "tabbar"
          : el.getAttribute("data-attn-legend") !== null ? "legend"
          : el.getAttribute("data-attn-filters") !== null ? "filters"
          : "zoom-controls",
        el,
        l: r.left, t: r.top, r: r.right, b: r.bottom,
        w: r.width, h: r.height,
      };
    };
    const boxes = chromeEls.map(boxOf);
    // 1. Every band fully inside the panel viewport (nothing cropped).
    for (const b of boxes) {
      add(
        `the ${b.id} band sits fully inside the viewport`,
        b.l >= panelRect.left - 0.5 && b.t >= panelRect.top - 0.5 &&
          b.r <= panelRect.right + 0.5 && b.b <= panelRect.bottom + 0.5,
        `[${Math.round(b.l)},${Math.round(b.t)}]→[${Math.round(b.r)},${Math.round(b.b)}] (panel ${Math.round(panelRect.width)}×${Math.round(panelRect.height)})`,
      );
    }
    // 2. No two bands overlap (siblings; pairs sharing an element's subtree
    //    would be parent-child and none of these are).
    const overlapArea = (a, b) =>
      Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) *
      Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const area = overlapArea(a, b);
        add(`the ${a.id} band does not cover the ${b.id} band`, area <= 0.5, `${area.toFixed(0)}px² overlap`);
      }
    }
    // 3. Required controls: fully inside the viewport and hit-testable.
    for (const selector of params.reachable ?? []) {
      const el = document.querySelector(selector);
      if (el === null) {
        add(`${selector} present`, false, "absent");
        continue;
      }
      const b = boxOf(el);
      add(
        `${selector} sits fully inside the viewport`,
        b.l >= panelRect.left - 0.5 && b.t >= panelRect.top - 0.5 &&
          b.r <= panelRect.right + 0.5 && b.b <= panelRect.bottom + 0.5,
        `[${Math.round(b.l)},${Math.round(b.t)}]→[${Math.round(b.r)},${Math.round(b.b)}]`,
      );
      const at = document.elementFromPoint((b.l + b.r) / 2, (b.t + b.b) / 2);
      add(
        `${selector} is hit-testable at its center`,
        at !== null && (at === b.el || b.el.contains(at)),
        at === null ? "no element at point" : at === b.el || b.el.contains(at) ? "reached" : `${at.tagName}.${String(at.className ?? "").slice(0, 40)}`,
      );
    }
    // 4. No layout mark intersects a chrome band at the fitted view.
    if (params.unitsClear !== false) {
      const units = [...document.querySelectorAll("[data-attn-mark], [data-attn-region]")];
      if (units.length === 0) {
        add("layout marks present", false, "no [data-attn-mark]/[data-attn-region] found");
      } else {
        const covered = [];
        for (const unit of units) {
          const b = boxOf(unit);
          const label =
            unit.getAttribute("data-thread-id") ??
            unit.getAttribute("data-attn-region") ??
            unit.getAttribute("data-attn-mark") ??
            "unit";
          for (const cb of boxes) {
            if (overlapArea(b, cb) > 0.5) {
              covered.push(
                `${label} ∩ ${cb.id} ([${Math.round(b.l)},${Math.round(b.t)}]→[${Math.round(b.r)},${Math.round(b.b)}])`,
              );
              break;
            }
          }
        }
        add("no card or control sits under the floating chrome", covered.length === 0,
          covered.length === 0 ? `${units.length} marks all clear of ${boxes.length} chrome bands` : covered.slice(0, 4).join(", "));
      }
    }
    return {
      pass: checks.every((c) => c.ok),
      checks,
      detail: checks.every((c) => c.ok)
        ? `${boxes.length} chrome bands coherent${params.reachable?.length ? `, ${params.reachable.length} control(s) reachable` : ""}`
        : checks.filter((c) => !c.ok).map((c) => c.name).join("; "),
    };
  }, params);
  const shot = `${evidenceDir}/${slug}.png`;
  await page.screenshot({ path: shot });
  return { ...outcome, evidence: shot.replace(`${repo}/`, "") };
}

/**
 * The viewport a suite runs at: the shared desktop default (the runner's
 * launch viewport), or a suite-declared override — phone suites set
 * `viewport: {width: 390, height: 844}` (the screenshot automation's phone
 * viewport) at the suite level. A case may override it per-case with the same
 * shape; overrides are applied at page/case start, before the first step.
 */
const DESKTOP_VIEWPORT = { width: 1280, height: 800 };

function viewportLabel(viewport) {
  return `${viewport.width}×${viewport.height}`;
}

/**
 * Keyboard-operability probe: focus an element and press a key through the
 * real browser (Cdp keyboard, not a synthetic event), then report the
 * element's post-press value. Used to prove the idle slider works without a
 * pointer (the suite pairs it with a caption/counts `waitFor`).
 */
/**
 * The runner-side assertChrome case: the chrome layout settles on the map's
 * opening (click → render → world report → fit), so the probe polls until it
 * passes or the deadline expires — the runner's other layout assertions are
 * bounded waits, and an instant probe would read a pre-fit frame as failure.
 * The last outcome wins the screenshot and the detail.
 */
async function runAssertChrome(page, evidenceDir, slug, params) {
  const deadline = Date.now() + 8000;
  let outcome = null;
  while (Date.now() < deadline) {
    outcome = await assertChromeLayout(page, evidenceDir, slug, params);
    if (outcome.pass) break;
    await sleep(150);
  }
  return outcome;
}

/**
 * Keyboard-operability probe: focus an element and press a key through the
 * real browser (CDP keyboard, not a synthetic event), then report the
 * element's post-press value. Used to prove the idle slider works without a
 * pointer (the suite pairs it with a caption/counts `waitFor`).
 */
async function pressKey(page, params) {
  const selector = params.selector;
  const key = params.key ?? "ArrowDown";
  const focused = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!(el instanceof HTMLElement)) return false;
    el.focus();
    return document.activeElement === el;
  }, selector);
  if (!focused) {
    return { pass: false, detail: `no focusable element for ${selector}` };
  }
  await page.keyboard.press(key);
  const value = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el instanceof HTMLInputElement ? el.value : null;
  }, selector);
  const want = params.expectValue ?? null;
  const pass = want === null ? true : String(value) === String(want);
  return {
    pass,
    detail: `focused ${selector}, pressed ${key}, value now ${value === null ? "n/a" : JSON.stringify(value)}${want === null ? "" : ` (want ${JSON.stringify(want)})`}`,
  };
}

/** The hover card's authored width (mirrors CARD_W in views/HoverCard.tsx). */
const CARD_W = 300;

if (suiteFiles.length === 0) {
  console.error("uat: no suites found under tests/manual/");
  process.exit(2);
}

// The harness serves the plugin's compiled CSS from dist/ — build first.
try {
  await access(`${repo}/dist/app.css`);
} catch {
  console.error("uat: dist/app.css is missing — run `npm run build` first (the harness serves the compiled bundle).");
  process.exit(2);
}

// ---------- in-page probes ----------

const THROBBER_PROBE = `(() => {
  const el = document.querySelector(${JSON.stringify(SPINNER_SELECTOR)});
  if (el === null) return { present: false };
  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const animations = el.getAnimations();
  // Occlusion: whatever sits at the ring's painted center point must be the
  // ring itself (or its row) — a chrome overlay painting over the throbber
  // makes it invisible no matter how well it animates (UAT TC-01 regression).
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const atPoint = document.elementFromPoint(cx, cy);
  const hit = atPoint === el ? "ring" : el.contains(atPoint) || atPoint?.contains(el) === true ? "row" : atPoint?.tagName?.toLowerCase() ?? "none";
  return {
    present: true,
    width: rect.width,
    height: rect.height,
    animationName: cs.animationName,
    animationCount: animations.length,
    t0: animations[0]?.currentTime ?? null,
    hit,
  };
})()`;

const THROBBER_PROGRESS = `(() => {
  const el = document.querySelector(${JSON.stringify(SPINNER_SELECTOR)});
  if (el === null) return { present: false };
  return { present: true, t: el.getAnimations()[0]?.currentTime ?? null };
})()`;

function consoleCapture(page) {
  const lines = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) lines.push(`${message.type()}: ${message.text()}`);
  });
  page.on("pageerror", (error) => lines.push(`pageerror: ${error.message}`));
  return lines;
}

async function clickTab(page, label) {
  await page.evaluate(() => window.__profile?.mark("click-flow-tab"));
  return page.evaluate((target) => {
    const buttons = [...document.querySelectorAll("button")];
    const button = buttons.find((candidate) => candidate.textContent?.trim() === target);
    if (button === undefined) return false;
    button.click();
    return true;
  }, label);
}

/**
 * Hover the first element matching `selector` with a real mouse move, then
 * report what the hover card did. `puppeteer`'s own `hover` is used (not a
 * synthetic pointer event) so the pointerType is genuinely "mouse" and the
 * card's own mouse gate admits it.
 */
async function hoverCard(page, evidenceDir, slug, selector) {
  const handle = await page.$(selector);
  if (handle === null) return { pass: false, detail: `no element for ${selector}`, checks: [] };
  await handle.hover();
  // The card fetches its snippet on hover, so give it a beat to land.
  await sleep(400);
  const probe = await page.evaluate((cardW) => {
    const card = document.querySelector("[data-attn-hover-card]");
    if (card === null) return { present: false };
    const rect = card.getBoundingClientRect();
    const panel = card.closest("[data-bb-plugin]") ?? document.body;
    const panelRect = panel.getBoundingClientRect();
    const title = card.querySelector("[data-attn-hover-title]");
    const snippet = card.querySelector("[data-attn-hover-snippet]");
    // The card is portalled onto the panel root, outside the camera-scaled
    // world layer, so a camera zoom must not scale it. `offsetWidth` is the
    // unscaled layout width and `getBoundingClientRect().width` is the painted
    // width: any inherited scale would make them diverge.
    const authored = card.offsetWidth;
    // Occlusion: the card is deliberately pointer-events:none (it must never
    // eat a hover), so elementFromPoint is blind to it by design and cannot be
    // used. Paint order is the real question: does any other visible element
    // with a higher stacking order cover the card's center? Compare the card's
    // z-index against every positioned ancestor-sibling that also covers the
    // point, which is what the floating chrome would be.
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const cardZ = Number(getComputedStyle(card).zIndex) || 0;
    const covers = (el) => {
      if (el === card || card.contains(el) || el.contains(card)) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return false;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0") return false;
      return (Number(cs.zIndex) || 0) >= cardZ;
    };
    const blockers = [...panel.querySelectorAll("*")].filter(covers);
    return {
      present: true,
      width: rect.width,
      height: rect.height,
      authored,
      centerX: cx,
      title: title?.textContent?.trim() ?? "",
      snippetState: snippet?.getAttribute("data-attn-hover-snippet") ?? "missing",
      snippetText: snippet?.textContent?.trim() ?? "",
      insidePanel:
        rect.left >= panelRect.left - 1 &&
        rect.top >= panelRect.top - 1 &&
        rect.right <= panelRect.right + 1 &&
        rect.bottom <= panelRect.bottom + 1,
      blockerCount: blockers.length,
      blockers: blockers.slice(0, 3).map((el) => el.getAttribute("class") ?? el.tagName),
      // The camera lives in a transform on the world layer. The card must have
      // no transformed ancestor between itself and the panel root; otherwise
      // a zoom would scale it and drag it off its dot. This is the assertion
      // that the portal really escapes the camera.
      transformedAncestors: (() => {
        const found = [];
        for (let el = card.parentElement; el !== null && el !== panel; el = el.parentElement) {
          const t = getComputedStyle(el).transform;
          if (t !== "none" && t !== "") found.push(el.className || el.tagName);
        }
        return found;
      })(),
    };
  }, CARD_W);
  const shot = `${evidenceDir}/${slug}.png`;
  await page.screenshot({ path: shot });
  if (!probe.present) {
    return {
      pass: false,
      detail: "no hover card mounted",
      checks: [{ name: "card mounted", ok: false }],
      evidence: shot.replace(`${repo}/`, ""),
    };
  }
  const checks = [
    { name: "card mounted", ok: probe.present },
    { name: "full title present", ok: probe.title.length > 0, detail: probe.title },
    { name: "snippet resolved", ok: probe.snippetState !== "loading" && probe.snippetState !== "missing", detail: probe.snippetState },
    { name: "card inside panel", ok: probe.insidePanel },
    {
      name: "card escapes the camera",
      ok: probe.transformedAncestors.length === 0,
      detail: probe.transformedAncestors.length === 0 ? "no transformed ancestor" : probe.transformedAncestors.join(", "),
    },
    {
      name: "card keeps its authored width",
      ok: probe.authored > 0 && Math.abs(probe.width - probe.authored) < 1,
      detail: `painted ${probe.width}px, laid out ${probe.authored}px`,
    },
    { name: "card not occluded", ok: probe.blockerCount === 0, detail: probe.blockers.join(", ") },
  ];
  const pass = checks.every((c) => c.ok);
  return {
    pass,
    checks,
    detail: pass ? `card "${probe.title}" (${probe.snippetState})` : checks.filter((c) => !c.ok).map((c) => c.name).join("; "),
    evidence: shot.replace(`${repo}/`, ""),
  };
}

/**
 * Assert the burn-rate pulse: every working unit with a rate carries an inline
 * `attn-pulse` animation whose duration follows `pulsePeriodMs`, and a busier
 * thread's duration is strictly shorter. Reads the DOM, so it verifies what the
 * operator actually sees rather than the mapper in isolation.
 */
async function assertPulse(page) {
  const probe = await page.evaluate(() => {
    const units = [...document.querySelectorAll("[data-attn-unit][data-attn-pulse]")];
    if (units.length === 0) return { units: [] };
    return {
      units: units.map((el) => ({
        threadId: el.getAttribute("data-thread-id") ?? "",
        period: Number(el.getAttribute("data-attn-pulse")),
        animation: getComputedStyle(el).animationName,
        duration: getComputedStyle(el).animationDuration,
      })),
    };
  });
  if (probe.units.length === 0) {
    return { pass: false, detail: "no pulsing units carry a period", checks: [{ name: "pulsing units present", ok: false }] };
  }
  const animated = probe.units.filter((u) => u.animation === "attn-pulse");
  const byPeriod = new Map(probe.units.map((u) => [u.period, u]));
  const find = (id) => probe.units.find((u) => u.threadId === id);
  const hot = find("thr_running");
  const slow = find("thr_running_slow");
  // The operator's literal requirement: 10× the tokens, 10× the pulses.
  const ratio = hot && slow ? slow.period / hot.period : null;
  const checks = [
    { name: "every pulsing unit animates", ok: animated.length === probe.units.length, detail: `${animated.length}/${probe.units.length}` },
    { name: "periods are positive", ok: probe.units.every((u) => Number.isFinite(u.period) && u.period > 0) },
    { name: "rates produce distinct periods", ok: byPeriod.size > 1, detail: `${byPeriod.size} distinct period(s)` },
    {
      name: "10× burn is 10× the pulse",
      ok: ratio !== null && Math.abs(ratio - 10) < 0.01,
      detail: ratio === null ? "missing thr_running or thr_running_slow" : `ratio ${ratio.toFixed(3)}`,
    },
  ];
  const pass = checks.every((c) => c.ok);
  return {
    pass,
    checks,
    detail: pass ? `${probe.units.length} pulsing units, ${byPeriod.size} periods` : checks.filter((c) => !c.ok).map((c) => c.name).join("; "),
  };
}

/** The TC-01 heart: mounted/size/animation assertions with a mid-spin screenshot. */async function assertThrobber(page, evidenceDir, slug) {
  const first = await page.evaluate(THROBBER_PROBE);
  if (!first.present) {
    return { pass: false, detail: `no spinner element is mounted during the shape load (selector: ${SPINNER_SELECTOR})` };
  }
  await sleep(300);
  const second = await page.evaluate(THROBBER_PROGRESS);
  const shot = `${evidenceDir}/${slug}.png`;
  await page.screenshot({ path: shot });
  const checks = [
    { name: "spinner mounted", ok: first.present },
    { name: "non-zero box", ok: first.width > 8 && first.height > 8, detail: `${first.width}×${first.height}` },
    { name: "animation is attn-spin", ok: first.animationName === "attn-spin", detail: first.animationName },
    { name: "animation attached", ok: first.animationCount > 0, detail: `${first.animationCount} animation(s)` },
    {
      name: "animation time advances",
      ok: second.present && first.t0 !== null && second.t !== null && second.t > first.t0,
      detail: `${first.t0}ms → ${second.t}ms over the 300ms sample`,
    },
    {
      name: "not occluded by chrome",
      ok: first.hit === "ring" || first.hit === "row",
      detail: first.hit,
    },
  ];
  const pass = checks.every((check) => check.ok);
  return {
    pass,
    checks,
    screenshot: shot.replace(`${repo}/`, ""),
    detail: pass ? "spinner visible and rotating" : checks.filter((check) => !check.ok).map((check) => check.name).join("; "),
  };
}

// ---------- swimlane token-flow helpers ----------

/**
 * Layout-invariant probes for the token-flow swimlanes, run in the page. Each
 * check reads the data-attn-* marks the view paints, so the assertions track
 * what actually rendered, not a re-derivation of the model.
 */
async function swimlaneCheck(page, check, order = null, rows = null) {
  const outcome = await page.evaluate(async ({ which, wantOrder, wantRows }) => {
    const checks = [];
    const add = (name, ok, detail) => checks.push({ name, ok, detail });
    const svg = document.querySelector('svg[aria-label="token flow swimlanes"]');
    if (svg === null) return { pass: false, detail: "the token flow stage is not mounted", checks: [{ name: "stage", ok: false, detail: "no swimlane svg" }] };
    const rects = (sel) => [...document.querySelectorAll(sel)];
    const box = (el) => {
      const r = el.getBoundingClientRect();
      const id =
        el.getAttribute("data-attn-row-rect") ??
        el.getAttribute("data-attn-lane-rect") ??
        el.getAttribute("data-attn-row") ??
        el.getAttribute("data-attn-lane") ??
        "";
      return { id, l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
    };

    if (which === "stack") {
      const rows = rects("[data-attn-row-rect]");
      add("rows present", rows.length >= 2, `${rows.length} project rows`);
      const boxes = rows.map(box);
      for (let i = 1; i < boxes.length; i++) {
        add(`row ${boxes[i].id} stacks below ${boxes[i - 1].id}`, boxes[i].t >= boxes[i - 1].b - 0.5, `${boxes[i].t} >= ${boxes[i - 1].b}`);
      }
      const widths = new Set(boxes.map((b) => Math.round(b.w)));
      const lefts = new Set(boxes.map((b) => Math.round(b.l)));
      add("rows share one full width (never tiled)", widths.size === 1 && lefts.size === 1, `lefts ${[...lefts]} widths ${[...widths]}`);
      const stage = document.querySelector("[data-attn-stage]");
      if (stage !== null) {
        const sr = stage.getBoundingClientRect();
        add("the stack fits the stage width", boxes.every((b) => b.r <= sr.right + 1 && b.l >= sr.left - 1), `stage ${sr.left.toFixed(0)}..${sr.right.toFixed(0)}`);
      }
      return { pass: checks.every((c) => c.ok), checks, detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "projects pile vertically, one full-width row each" };
    }

    if (which === "lanes") {
      const lanes = rects("[data-attn-lane-rect]");
      add("four lanes", lanes.length === 4, `${lanes.length} lanes`);
      if (lanes.length !== 4) return { pass: false, checks, detail: "expected four lanes" };
      const boxes = lanes.map(box);
      add("lane order", JSON.stringify(boxes.map((b) => b.id)) === JSON.stringify(["working", "needs-you", "unread", "idle"]), boxes.map((b) => b.id).join(", "));
      for (let i = 1; i < boxes.length; i++) {
        // Occlusion: no lane may overlap the one before it (a gutter separates them).
        add(`${boxes[i].id} does not overlap ${boxes[i - 1].id}`, boxes[i].l >= boxes[i - 1].r - 0.5, `left ${boxes[i].l.toFixed(1)} >= right ${boxes[i - 1].r.toFixed(1)}`);
      }
      const heights = boxes.map((b) => Math.round(b.h));
      add("lanes share one height band", new Set(heights).size === 1, `heights ${[...new Set(heights)]}`);
      // The lane band sits inside the row, below the header (no lane under it).
      const rowEl = document.querySelector('[data-attn-row][data-expanded="true"] [data-attn-row-rect]');
      if (rowEl !== null) {
        const rb = box(rowEl);
        add("lanes sit inside the row", boxes.every((b) => b.l >= rb.l - 0.5 && b.r <= rb.r + 0.5), `row ${rb.l.toFixed(1)}..${rb.r.toFixed(1)}`);
        add("lanes sit below the row header", boxes.every((b) => b.t >= rb.t + 60), "lanes start below the expanded header");
      }
      // The whole world must fit the stage: no lane may be painted off-screen.
      const stage = document.querySelector("[data-attn-stage]");
      if (stage !== null) {
        const sr = stage.getBoundingClientRect();
        add("all four lanes fit the stage width", boxes.every((b) => b.r <= sr.right + 1), `last lane ends ${Math.max(...boxes.map((b) => b.r)).toFixed(0)}, stage ends ${sr.right.toFixed(0)}`);
      }
      return { pass: checks.every((c) => c.ok), checks, detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "four lanes tiled left→right, gutter-separated, no overlap" };
    }

    if (which === "rivers") {
      const lane = document.querySelector('[data-attn-lane="working"]');
      if (lane === null) return { pass: false, checks, detail: "no working lane" };
      const order = [...lane.querySelectorAll("[data-attn-card], [data-attn-river]")];
      const cards = order.filter((el) => el.hasAttribute("data-attn-card"));
      const rivers = order.filter((el) => el.hasAttribute("data-attn-river"));
      add("rivers present", rivers.length > 0, `${rivers.length} rivers`);
      add("a card per river", rivers.length === cards.length, `${cards.length} cards, ${rivers.length} rivers`);
      // Z-order: every river paints after every card (rivers in front of cards).
      const lastCard = order.map((el, i) => (el.hasAttribute("data-attn-card") ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
      const firstRiver = order.findIndex((el) => el.hasAttribute("data-attn-river"));
      add("rivers in front of every card", firstRiver > lastCard, `first river @${firstRiver}, last card @${lastCard}`);
      // Z-order among rivers: deepest first (the grandchild's river is furthest back).
      const depths = rivers.map((el) => Number(el.getAttribute("data-depth")));
      const deepestFirst = depths.every((d, i) => i === 0 || depths[i - 1] >= d);
      add("rivers paint deepest-first", deepestFirst, `depths ${depths.join(",")}`);
      // Every river leaves the one project mouth.
      const mouth = lane.querySelector("[data-attn-mouth]");
      add("one mouth", mouth !== null, mouth === null ? "no mouth" : "mouth present");
      if (mouth !== null) {
        const mx = mouth.getAttribute("cx");
        const my = mouth.getAttribute("cy");
        const starts = rivers.map((el) => `${el.getAttribute("data-mouth-x")},${el.getAttribute("data-mouth-y")}`);
        const want = `${mx},${my}`;
        add("all rivers from the one mouth", starts.every((s) => s === want), `starts ${[...new Set(starts)].join(" | ")} vs mouth ${want}`);
      }
      // Other lanes carry no rivers.
      const others = rects("[data-attn-lane]").filter((el) => el.getAttribute("data-attn-lane") !== "working");
      add("non-working lanes carry no rivers", others.every((el) => el.querySelector("[data-attn-river]") === null), "needs-you/unread/idle are cards only");
      return { pass: checks.every((c) => c.ok), checks, detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "rivers in front of cards, deepest first, all from one mouth" };
    }

    if (which === "counts") {
      // The operator's bug: a row reporting working threads while the Working
      // lane drew none. A lane's header count may exceed the cards it draws
      // (a collapsed same-lane parent hides its nested children), but never the
      // other way round, the row's working count must equal the Working lane's
      // header, and the Working lane must not be empty when the row says it has
      // working threads.
      const rowEl = document.querySelector('[data-attn-row][data-expanded="true"]');
      if (rowEl === null) return { pass: false, checks, detail: "no expanded row" };
      const laneEls = [...rowEl.querySelectorAll("[data-attn-lane]")];
      for (const ln of laneEls) {
        const want = Number(ln.getAttribute("data-count"));
        const got = ln.querySelectorAll("[data-attn-card]").length;
        add(`${ln.getAttribute("data-attn-lane")} never draws more than it counts`, got <= want, `header ${want}, drawn ${got}`);
      }
      const workingLane = laneEls.find((l) => l.getAttribute("data-attn-lane") === "working");
      const rowWorking = Number(rowEl.getAttribute("data-working"));
      const drawnWorking = workingLane === undefined ? -1 : workingLane.querySelectorAll("[data-attn-card]").length;
      const laneWorking = workingLane === undefined ? -1 : Number(workingLane.getAttribute("data-count"));
      add("the row's working count matches the Working lane header", rowWorking === laneWorking, `row ${rowWorking}, lane ${laneWorking}`);
      add("the Working lane is not empty when the row reports working threads", rowWorking === 0 || drawnWorking > 0, `row ${rowWorking}, drawn ${drawnWorking}`);
      return { pass: checks.every((c) => c.ok), checks, detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "lane counts are consistent with the cards drawn" };
    }

    if (which === "links") {
      // Provider → project is a river like any other: a filled band sized by
      // the flow, translucent, with a bead ridge when the segment is live.
      const links = rects("[data-attn-link]");
      add("provider→project rivers exist", links.length > 0, `${links.length} links`);
      if (links.length === 0) return { pass: false, checks, detail: "no provider→project rivers" };
      const widths = links.map((el) => Number(el.getAttribute("data-w")));
      add(
        "the widest provider→project river is a band, not a hairline",
        Math.max(...widths) > 10,
        `widths ${widths.map((w) => w.toFixed(1)).join(",")}`,
      );
      add(
        "every provider→project river is a filled band",
        links.every((el) => {
          const fill = el.querySelector("path")?.getAttribute("fill");
          return fill !== null && fill !== "none";
        }),
        "band fill present",
      );
      const live = links.filter((el) => Number(el.getAttribute("data-rate")) > 0);
      const quiet = links.filter((el) => Number(el.getAttribute("data-rate")) <= 0);
      add(
        "live provider→project rivers carry a bead ridge",
        live.length > 0 && live.every((el) => el.querySelector("path[stroke-dasharray]") !== null),
        `${live.length} live, ${quiet.length} quiet`,
      );
      add(
        "quiet provider→project rivers stay bead-free",
        quiet.every((el) => el.querySelector("path[stroke-dasharray]") === null),
        `${quiet.length} quiet links`,
      );
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "provider→project rivers are bands with beads when live",
      };
    }

    if (which === "group-collapsed" || which === "group-expanded") {
      const heads = rects("[data-attn-card][data-has-group='true']");
      const want = which === "group-collapsed" ? "false" : "true";
      const head = heads.find((el) => el.getAttribute("data-open") === want);
      add("a group head is present", head !== undefined, `${heads.length} group heads; wanting open=${want}`);
      if (head !== undefined) {
        const text = head.textContent ?? "";
        if (which === "group-collapsed") add("collapsed head shows the subtree sum (Σ)", text.includes("Σ"), text.trim());
        else add("expanded head shows own flow", /own \d/.test(text) && !text.includes("Σ"), text.trim());
      }
      return { pass: checks.every((c) => c.ok), checks, detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || `group head (${which}) reads correctly` };
    }

    if (which === "tiers") {
      // Tier 1 (outer boxes) = ACP provider / subscription; Tier 2 (inner
      // boxes) = subscription+model / model. Outer heights wrap their inner
      // boxes; every box height encodes active flow (taller = more tok/min).
      const group = document.querySelector("[data-attn-tiers]");
      if (group === null) {
        return { pass: false, checks: [{ name: "tiers group", ok: false, detail: "no [data-attn-tiers]" }], detail: "the tier boxes are not mounted" };
      }
      const mode = group.getAttribute("data-attn-tiers");
      add("Tier-1 grouping is declared", mode === "provider" || mode === "subscription", `mode=${mode}`);
      const t1 = [...group.querySelectorAll("[data-attn-tier1]")];
      const t2 = [...group.querySelectorAll("[data-attn-tier2]")];
      add("hottest-first nested Tier-1 boxes exist", t1.length >= 2, `${t1.length} outer boxes`);
      add("Tier-2 boxes nest inside the Tier-1 boxes", t2.length >= t1.length, `${t2.length} inner boxes`);
      let wrapped = 0;
      const flat = [];
      for (const g of t1) {
        const h1 = Number(g.getAttribute("data-tier1-h"));
        const inner = [...g.querySelectorAll("[data-attn-tier2]")];
        add(`${g.getAttribute("data-attn-tier1")} nests at least one box`, inner.length >= 1, `${inner.length} inner`);
        const sum = inner.reduce((s, el) => s + Number(el.getAttribute("data-tier2-h")), 0);
        if (h1 >= sum - 1) wrapped++;
        for (const el of inner) {
          flat.push({ id: el.getAttribute("data-attn-tier2"), f: Number(el.getAttribute("data-tier2-flow")), h: Number(el.getAttribute("data-tier2-h")) });
        }
      }
      add("every outer box wraps its inner boxes", wrapped === t1.length, `${wrapped}/${t1.length}`);
      const byFlow = [...flat].sort((a, b) => a.f - b.f);
      let monotone = true;
      for (let i = 1; i < byFlow.length; i++) if (byFlow[i].h < byFlow[i - 1].h - 0.5) monotone = false;
      add(
        "taller = more tokens/min (height monotone in flow)",
        monotone,
        byFlow.map((x) => `${Math.round(x.f)}→${x.h}`).join(", ") || "no inner boxes",
      );
      const minH = flat.length > 0 ? Math.min(...flat.map((x) => x.h)) : 0;
      add("inner box heights keep a legibility floor", flat.length > 0 && minH >= 20, `min ${minH}px`);
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || `nested tier boxes read correctly (${mode})`,
      };
    }

    if (which === "tier-colors") {
      // Issue #17: grey is the idle ramp's colour, so a Tier-1 group that still
      // has an active thread or live flow must never paint it — not the box,
      // not the Tier-1 → project river, not a working card's provider mark.
      // The fixture (?tierOtherLive=1) adds a LIVE "synth-extra" other-family
      // group and a fully IDLE "atlas" one, so both halves of the rule show.
      const themeEl = document.querySelector(".attn-theme") ?? document.querySelector("[data-bb-plugin]");
      if (themeEl === null) {
        return { pass: false, checks, detail: "no .attn-theme scope to resolve the grey token" };
      }
      const probe = document.createElement("span");
      probe.style.color = "var(--attn-grey-2)";
      themeEl.appendChild(probe);
      const grey = getComputedStyle(probe).color;
      probe.remove();
      const paint = (el, prop) => (el === null || el === undefined ? "" : getComputedStyle(el)[prop]);

      const liveBoxes = rects("[data-attn-tier1][data-tier1-live='true']");
      add("a live Tier-1 group is on stage", liveBoxes.length > 0, `${liveBoxes.length} live group(s)`);
      for (const g of liveBoxes) {
        const rs = [...g.querySelectorAll("rect")];
        const id = g.getAttribute("data-attn-tier1");
        const fill = paint(rs[0], "fill");
        const stroke = paint(rs[1], "stroke");
        add(`${id}: a live group box is not the idle grey`, fill !== grey && stroke !== grey, `fill ${fill}, stroke ${stroke}, grey ${grey}`);
      }
      const idleOther = document.querySelector("[data-attn-tier1='atlas']");
      add("the all-idle other group is on stage", idleOther !== null, idleOther === null ? "no atlas box" : "atlas present");
      if (idleOther !== null) {
        const rs = [...idleOther.querySelectorAll("rect")];
        add(
          "an all-idle other group keeps the grey",
          paint(rs[1], "stroke") === grey,
          `stroke ${paint(rs[1], "stroke")}, grey ${grey}`,
        );
      }
      // A river that reports live activity must not be grey either half of its path.
      const liveLinks = rects("[data-attn-link]").filter((el) => Number(el.getAttribute("data-rate")) > 0);
      add("live Tier-1 → project rivers are on stage", liveLinks.length > 0, `${liveLinks.length} live link(s)`);
      for (const el of liveLinks) {
        const fill = paint(el.querySelector("path"), "fill");
        add(
          `${el.getAttribute("data-attn-link")} carries a non-grey live flow`,
          fill !== grey,
          `fill ${fill}, grey ${grey}`,
        );
      }
      // Every Working-lane card's provider mark: the thread is active, so the
      // accent must never be grey.
      const workingMarks = rects('[data-attn-lane="working"] [data-attn-card]').map((g) => ({
        id: g.getAttribute("data-attn-card"),
        fill: paint(g.querySelectorAll("rect")[1], "fill"),
      }));
      add("working cards are on stage", workingMarks.length > 0, `${workingMarks.length} card(s)`);
      for (const m of workingMarks) {
        add(`${m.id}: an active card's provider mark is not grey`, m.fill !== grey, `fill ${m.fill}, grey ${grey}`);
      }
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "live groups and their rivers carry a non-grey colour; an all-idle other group keeps the grey",
      };
    }

    if (which === "toggle") {
      // The view-chrome toggle swaps Tier 1 between the subscription (the
      // default axis) and the ACP provider — and Tier 2 between the model and
      // the subscription+model pair — whichever way it currently points.
      const before = document.querySelector("[data-attn-tiers]")?.getAttribute("data-attn-tiers") ?? null;
      const keysBefore = [...document.querySelectorAll("[data-attn-tier1]")].map((el) => el.getAttribute("data-attn-tier1")).join(",");
      const target = before === "provider" ? "subscription" : "provider";
      const btn = document.querySelector(`[data-attn-tier-mode="${target}"]`);
      add("the Tier-1 toggle is present", btn !== null, before === null ? "no tiers group" : `mode=${before}`);
      if (btn === null) return { pass: false, checks, detail: "no toggle button" };
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      const after = document.querySelector("[data-attn-tiers]")?.getAttribute("data-attn-tiers") ?? null;
      const keysAfter = [...document.querySelectorAll("[data-attn-tier1]")].map((el) => el.getAttribute("data-attn-tier1")).join(",");
      add("clicking the toggle swaps the Tier-1 axis", after === target, `${before} → ${after}`);
      add("the Tier-1 keys change with the axis", keysAfter !== keysBefore, `${keysBefore || "(none)"} → ${keysAfter || "(none)"}`);
      const inner = [...document.querySelectorAll("[data-attn-tier2]")].map((el) => el.getAttribute("data-attn-tier2"));
      add("Tier-2 boxes are re-keyed too", inner.length > 0, `${inner.length} inner boxes`);
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || `Tier-1 swapped ${before} → ${after}`,
      };
    }

    if (which === "frame") {
      // Issue #24: the Tier-1 column can run taller than the project stack. The
      // frame (the SVG world) must cover both stacks, and the stage's own
      // scroll must bring the last group into view. A frame sized to the rows
      // alone paints the lower groups outside the viewBox: clipped and
      // unreachable at any scroll position.
      const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/\s+/).map(Number);
      const frameH = Number.isFinite(vb[3]) ? vb[3] : 0;
      add("the frame declares a world height", frameH > 0, `viewBox height ${frameH}`);
      const groups = rects("[data-attn-tier1]").map((el) => {
        let bottom = 0;
        for (const r of el.querySelectorAll("rect")) {
          const y = Number(r.getAttribute("y"));
          const h = Number(r.getAttribute("height"));
          if (Number.isFinite(y) && Number.isFinite(h)) bottom = Math.max(bottom, y + h);
        }
        return { id: el.getAttribute("data-attn-tier1") ?? "?", el, bottom };
      });
      add("Tier-1 groups are on stage", groups.length >= 2, `${groups.length} groups`);
      if (groups.length === 0) return { pass: false, checks, detail: "no Tier-1 groups" };
      const deepest = groups.reduce((a, b) => (b.bottom > a.bottom ? b : a));
      add(
        "every Tier-1 group sits inside the frame",
        deepest.bottom <= frameH + 0.5,
        `last group ${deepest.id} ends at ${deepest.bottom.toFixed(1)}, frame ends at ${frameH}`,
      );
      const stage = document.querySelector("[data-attn-stage]");
      if (stage === null) {
        add("the stage is mounted", false, "no [data-attn-stage]");
        return { pass: false, checks, detail: "no stage" };
      }
      stage.scrollTop = stage.scrollHeight;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const sr = stage.getBoundingClientRect();
      const lb = deepest.el.getBoundingClientRect();
      add(
        `the last group (${deepest.id}) is reachable at the bottom of the stage`,
        lb.bottom <= sr.bottom + 1 && lb.top >= sr.top - 1,
        `group ${lb.top.toFixed(0)}..${lb.bottom.toFixed(0)}, stage ${sr.top.toFixed(0)}..${sr.bottom.toFixed(0)}`,
      );
      // The stage stays scrolled to its bottom on purpose: the case's profile
      // step captures the last group in view, the proof the column is reachable.
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail:
          checks.filter((c) => !c.ok).map((c) => c.name).join("; ") ||
          `the frame reaches ${deepest.id} and the whole Tier-1 column scrolls into view`,
      };
    }

    if (which === "quiet") {
      // A thread's rate that rounds below one whole token per minute must read
      // as "quiet", never the misleading "0 tok/min" (the operator's report).
      const texts = [...document.querySelectorAll("[data-attn-card] text, [data-attn-row] text")].map(
        (el) => el.textContent ?? "",
      );
      const zeros = [...new Set(texts.filter((t) => /(?:^|[^\d.])0 tok\/min/.test(t)))];
      add('no card or row reads "0 tok/min"', zeros.length === 0, zeros.length ? zeros.slice(0, 3).join(" | ") : "none");
      const quietCards = [...document.querySelectorAll("[data-attn-card]")].filter((el) =>
        /(?:^|[^\d.])quiet\b/.test(el.textContent ?? ""),
      );
      add("a barely-burning thread reads as quiet", quietCards.length > 0, `${quietCards.length} quiet card(s)`);
      const live = texts.filter((t) => /tok\/min/.test(t));
      add("a genuinely burning thread still shows tok/min", live.length > 0, `${live.length} live label(s)`);
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "a sub-token rate reads as quiet, never 0 tok/min",
      };
    }

    if (which === "series") {
      // The burn-series display contract (the sampling fix): a measured delta
      // spreads across every bucket its elapsed span covers — the interpolation
      // the legend declares — so a mid-turn burn lights several buckets instead
      // of piling into one fat newest bucket, and a burn that ended long ago
      // keeps the older part of the window off its baseline (the segmented
      // ring's coverage). Each row spec names a collapsed project row whose
      // sparkline carries its thread's series: { id, minElevated, lastElevated }.
      const specs = Array.isArray(wantRows) ? wantRows : [];
      if (specs.length === 0) {
        add("row specs present", false, "series check needs params.rows");
        return { pass: false, checks, detail: "no row specs" };
      }
      for (const spec of specs) {
        const row = document.querySelector(`[data-attn-row="${spec.id}"]`);
        if (row === null) {
          add(`row ${spec.id} mounted`, false, "not in the stack");
          continue;
        }
        const spark = [...row.querySelectorAll("path")].find((p) => /^M /.test(p.getAttribute("d") ?? ""));
        if (spark === undefined) {
          add(`row ${spec.id} has a sparkline`, false, "no spark path");
          continue;
        }
        const tokens = (spark.getAttribute("d") ?? "").match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
        const ys = tokens.filter((_, i) => i % 2 === 1);
        const baseline = Math.max(...ys);
        const elevated = ys.filter((y) => y < baseline - 0.75).length;
        const lastElevated = ys.length > 0 && ys[ys.length - 1] < baseline - 0.75;
        add(
          `${spec.id}: growth spans buckets (≥${spec.minElevated} elevated of ${ys.length})`,
          elevated >= spec.minElevated,
          `${elevated} elevated`,
        );
        add(
          `${spec.id}: ${spec.lastElevated ? "newest bucket still burning" : "newest bucket at rest"}`,
          lastElevated === spec.lastElevated,
          `last point ${lastElevated ? "elevated" : "at baseline"}`,
        );
        add(
          `${spec.id}: not one fat newest bucket`,
          !(elevated === 1 && lastElevated),
          `${elevated} elevated`,
        );
      }
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || "series shape spreads across buckets as the interpolation declares",
      };
    }

    if (which === "stack-order") {
      // The stack's rank order: every project row read top-to-bottom must
      // equal the wanted id order (the activity sort's end-to-end probe).
      const rows = rects("[data-attn-row-rect]").map(box).sort((a, b) => a.t - b.t);
      const ids = rows.map((b) => b.id);
      add("rows present", rows.length >= 2, `${rows.length} project rows`);
      if (Array.isArray(wantOrder) && wantOrder.length > 0) {
        add(
          `stack order is ${wantOrder.join(" → ")}`,
          JSON.stringify(ids) === JSON.stringify(wantOrder),
          ids.length ? ids.join(" → ") : "no rows",
        );
      }
      return {
        pass: checks.every((c) => c.ok),
        checks,
        detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || `stack order: ${ids.join(" → ")}`,
      };
    }

    return { pass: false, checks, detail: `unknown swimlane check "${which}"` };
  }, { which: check, wantOrder: order, wantRows: rows });
  return outcome;
}

/**
 * Scroll one lane with a wheel event and prove no other lane moved: read every
 * lane's card-group transform before and after, then require exactly the
 * scrolled lane to have changed.
 */
async function wheelLane(page, delta) {
  const transforms = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll("[data-attn-lane-cards]")].map((el) => [
          el.getAttribute("data-attn-lane-cards"),
          el.getAttribute("transform"),
        ]),
      ),
    );
  const target = await page.evaluate(() => {
    const lane = document.querySelector('[data-attn-lane][data-overflow="true"]');
    if (lane === null) return null;
    const r = lane.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: lane.getAttribute("data-attn-lane") };
  });
  if (target === null) return { pass: false, checks: [], detail: "no overflowing lane to scroll" };
  const before = await transforms();
  await page.evaluate(
    ({ x, y, d }) => {
      const lane = document.querySelector('[data-attn-lane][data-overflow="true"]');
      lane.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: d, deltaMode: 0, clientX: x, clientY: y }));
    },
    { x: target.x, y: target.y, d: delta },
  );
  await sleep(300);
  const after = await transforms();
  const moved = Object.keys(after).filter((id) => before[id] !== after[id]);
  const checks = [
    { name: "the scrolled lane moved", ok: moved.includes(target.id), detail: `${target.id} transform ${before[target.id]} → ${after[target.id]}` },
    {
      name: "no other lane moved",
      ok: moved.every((id) => id === target.id),
      detail: `moved: ${moved.join(", ") || "none"}`,
    },
  ];
  return { pass: checks.every((c) => c.ok), checks, detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || `${target.id} scrolled independently` };
}

/**
 * Sample one segment's bead paths twice and require the dash offsets to move:
 * the rivers must actually animate. `segment` picks which half of the path to
 * watch — "links" is provider→project, anything else is project→card. A static
 * flow view looks identical whether or not the live-activity beads work, so
 * each segment is asserted directly.
 */
async function assertBeadsAnimate(page, segment, selectorOverride) {
  const isLinks = segment === "links";
  const selector =
    selectorOverride ?? (isLinks ? "[data-attn-link] path[stroke-dasharray]" : '[data-attn-lane="working"] path[stroke-dasharray]');
  const label = selectorOverride !== undefined ? `the targeted (${selectorOverride})` : isLinks ? "provider→project" : "project→card";
  const sample = () =>
    page.evaluate(
      (sel) => [...document.querySelectorAll(sel)].map((p) => Number.parseFloat(p.style.strokeDashoffset || "0")),
      selector,
    );
  const before = await sample();
  await sleep(500);
  const after = await sample();
  const moved = before.filter((v, i) => v !== after[i]).length;
  const checks = [
    { name: `the ${label} rivers carry bead paths`, ok: before.length > 0, detail: `${before.length} bead paths` },
    {
      name: `the ${label} beads drift (the rivers animate)`,
      ok: before.length > 0 && moved > 0,
      detail: `${moved}/${before.length} offsets changed (${before.slice(0, 3).join(",")} → ${after.slice(0, 3).join(",")})`,
    },
  ];
  return {
    pass: checks.every((c) => c.ok),
    checks,
    detail: checks.filter((c) => !c.ok).map((c) => c.name).join("; ") || `${label} beads are drifting`,
  };
}

// ---------- execution ----------

async function runCase(page, evidenceDir, kase, suiteViewport) {
  const results = [];
  // The case's own viewport overrides the suite's (phone suites run the suite
  // viewport; a mixed-viewport suite marks the one case that differs).
  const viewport = kase.viewport ?? suiteViewport;
  if (viewport.width !== page.viewport().width || viewport.height !== page.viewport().height) {
    await page.setViewport({ width: viewport.width, height: viewport.height });
  }
  for (const step of kase.steps) {
    const entry = { order: step.order, action: step.action, pass: false, evidence: "", detail: "" };
    const slug = `${kase.id}-step${step.order}`;
    try {
      switch (step.action) {
        case "goto": {
          // Each case starts clean: drop the recorded navigate calls and the
          // persisted camera/tab store before the app boots, so a previous
          // case's zoom or navigation never leaks into this one.
          await page.evaluateOnNewDocument(() => {
            window.__navCalls = [];
            window.__splitCalls = [];
            try {
              window.localStorage.removeItem("activity-overview:camera");
            } catch {
              // localStorage can throw in embedded contexts; a clean start is
              // best-effort and the app tolerates a null store.
            }
          });
          await page.goto(`${harness.base}${step.params?.query ?? ""}`, { waitUntil: "networkidle0", timeout: 20_000 });
          await page.evaluate((selectors) => window.__profile?.watch(selectors), WATCH_SELECTORS);
          await page.evaluate(() => window.__profile?.mark("harness-opened"));
          // Cold-start insurance: the app's module graph (and React mount) can
          // lag the network-idle signal on vite's first transform; wait for
          // the readiness level this scenario needs before touching the UI.
          const level = step.params?.ready ?? "tabs";
          const ready = await page.waitForFunction(
            (mode) => {
              if (window.__profile === undefined) return false;
              if (mode === "profile") return true; // loading UI present is fine
              return document.querySelectorAll("button").length >= 6;
            },
            { polling: 200, timeout: 30_000 },
            level,
          );
          entry.pass = ready !== null;
          entry.detail = entry.pass ? `ready (${level})` : "harness never became ready";
          break;
        }
        case "clickTab": {
          entry.pass = await clickTab(page, step.params.label);
          entry.detail = entry.pass ? `clicked "${step.params.label}"` : `no button with text "${step.params.label}"`;
          break;
        }
        case "assertThrobber": {
          const outcome = await assertThrobber(page, evidenceDir, slug);
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          entry.evidence = outcome.screenshot ?? "";
          break;
        }
        case "waitFor": {
          const deadline = Date.now() + (step.params.timeout ?? 8000);
          let found = false;
          while (Date.now() < deadline) {
            found = await page.evaluate((text) => document.body?.innerText?.includes(text) ?? false, step.params.text);
            if (found) break;
            await sleep(100);
          }
          await page.evaluate(() => window.__profile?.mark("flow-tree-found"));
          // One more beat so the profile marks (spinner gone) settle, then
          // verify the spinner unmounted.
          await sleep(250);
          const spinnerGone = await page.evaluate(
            (selector) => document.querySelector(selector) === null,
            SPINNER_SELECTOR,
          );
          entry.pass = found && spinnerGone;
          entry.detail = found
            ? spinnerGone
              ? `tree text "${step.params.text}" painted; spinner unmounted`
              : `tree text "${step.params.text}" painted but the spinner is still mounted`
            : `timeout waiting for text "${step.params.text}"`;
          break;
        }
        case "assertGone": {
          entry.pass = await page.evaluate((selector) => document.querySelector(selector) === null, step.params.selector);
          entry.detail = entry.pass ? "absent" : "still mounted";
          break;
        }
        case "click": {
          // Click the first element matching `selector` (the harness's generic
          // gesture; the app's own attributes are the selectors). SVG elements
          // have no `.click()`, so dispatch a bubbling MouseEvent instead —
          // React's delegated handler sees it the same way.
          entry.pass = await page.evaluate((selector) => {
            const el = document.querySelector(selector);
            if (el === null) return false;
            el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
            return true;
          }, step.params.selector);
          entry.detail = entry.pass ? `clicked ${step.params.selector}` : `no element for ${step.params.selector}`;
          break;
        }
        case "type": {
          // Set an input's value the way React's controlled inputs accept: a
          // direct `.value` write is undone by React's re-render, so the value
          // goes through the input's own prototype setter followed by a
          // bubbling `input` event — the same signal real typing produces.
          entry.pass = await page.evaluate(({ selector, value }) => {
            const el = document.querySelector(selector);
            if (el === null || !(el instanceof HTMLInputElement)) return false;
            const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
            if (setter === undefined) return false;
            el.focus();
            setter.call(el, value);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            return true;
          }, { selector: step.params.selector, value: step.params.value ?? "" });
          entry.detail = entry.pass
            ? `typed "${step.params.value ?? ""}" into ${step.params.selector}`
            : `no input element for ${step.params.selector}`;
          break;
        }
        case "assertExists": {
          entry.pass = await page.evaluate((selector) => document.querySelector(selector) !== null, step.params.selector);
          entry.detail = entry.pass ? `${step.params.selector} present` : `${step.params.selector} absent`;
          break;
        }
        case "hover": {
          const outcome = await hoverCard(page, evidenceDir, slug, step.params.selector);
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          entry.evidence = outcome.evidence ?? "";
          break;
        }
        case "assertPulse": {
          const outcome = await assertPulse(page);
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          break;
        }
        case "assertChrome": {
          const outcome = await runAssertChrome(page, evidenceDir, slug, step.params ?? {});
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          entry.evidence = outcome.evidence ?? "";
          break;
        }
        case "pressKey": {
          const outcome = await pressKey(page, step.params ?? {});
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          break;
        }
        case "pointerAway": {
          // Move the real mouse off every unit so hover state can be asserted
          // to clear. A synthetic click would not move the pointer.
          await page.mouse.move(1, 1);
          await sleep(200);
          entry.pass = await page.evaluate(() => document.querySelector("[data-attn-hover-card]") === null);
          entry.detail = entry.pass ? "pointer left; card dismissed" : "card still open after the pointer left";
          break;
        }
        case "assertCount": {          const n = await page.evaluate((selector) => document.querySelectorAll(selector).length, step.params.selector);
          const want = step.params.equals ?? 1;
          entry.pass = n === want;
          entry.detail = `${n} match${n === 1 ? "" : "es"} for ${step.params.selector} (want ${want})`;
          break;
        }
        case "assertNavCalls": {
          // The mock SDK records every toThread call; assert the recorded
          // navigation, its count, and the thread id it fired with.
          const ids = await page.evaluate(() => (window.__navCalls ?? []).map((c) => c.toThread));
          const want = step.params.equals ?? 1;
          const wanted = step.params.threadId;
          const okCount = ids.length === want;
          const okId = wanted === undefined || ids.includes(wanted);
          entry.pass = okCount && okId;
          entry.detail = `nav calls ${JSON.stringify(ids)} (count ${ids.length}, want ${want}${wanted !== undefined ? `, id ${wanted}` : ""})`;
          break;
        }
        case "assertSplitCalls": {
          // The mock SDK records every split-aware open; assert how many the
          // click made (optionally for one thread) and that none of them was
          // a plain navigation.
          const calls = await page.evaluate(() => window.__splitCalls ?? []);
          const want = step.params.equals ?? 1;
          const wanted = step.params.threadId;
          const pool = wanted === undefined ? calls : calls.filter((c) => c.threadId === wanted);
          const plain = calls.filter((c) => c.split !== true).length;
          entry.pass = pool.length === want && plain === 0;
          entry.detail = `split calls ${JSON.stringify(calls)} (count ${pool.length}, want ${want}${wanted !== undefined ? `, id ${wanted}` : ""}, plain ${plain})`;
          break;
        }
        case "waitForSelector": {
          // Wait (bounded) until a selector appears — the swimlane view's data
          // arrives one RPC round-trip after the tab switch.
          const deadline = Date.now() + (step.params.timeout ?? 8000);
          let found = false;
          while (Date.now() < deadline) {
            found = await page.evaluate((selector) => document.querySelector(selector) !== null, step.params.selector);
            if (found) break;
            await sleep(100);
          }
          entry.pass = found;
          entry.detail = found ? `${step.params.selector} appeared` : `timeout waiting for ${step.params.selector}`;
          break;
        }
        case "swimlane": {
          const outcome = await swimlaneCheck(page, step.params?.check ?? "lanes", step.params?.order, step.params?.rows);
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          break;
        }
        case "assertBeads": {
          const outcome = await assertBeadsAnimate(page, step.params?.segment, step.params?.selector);
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          break;
        }
        case "wheelLane": {
          const outcome = await wheelLane(page, step.params?.delta ?? 240);
          entry.pass = outcome.pass;
          entry.detail = outcome.detail;
          entry.checks = outcome.checks;
          break;
        }
        case "profile": {
          const shot = `${evidenceDir}/${slug}-final.png`;
          await page.screenshot({ path: shot });
          entry.evidence = shot.replace(`${repo}/`, "");
          entry.profile = await page.evaluate(() => window.__profile.read());
          entry.pass = true;
          break;
        }
        default:
          entry.detail = `unknown action "${step.action}"`;
      }
    } catch (error) {
      entry.detail = `error: ${error.message}`;
      entry.evidence = `${evidenceDir}/${slug}-error.png`;
      await page.screenshot({ path: entry.evidence }).catch(() => {});
    }
    results.push(entry);
  }
  return { results, passed: results.every((entry) => entry.pass) };
}

// Unique port per run: a stray server from an earlier session must never
// serve stale transformed modules to a fresh suite run.
const harness = await startHarness(Number(process.env.HARNESS_PORT ?? String(5300 + (process.pid % 600))));
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  // PaintHolding can hide a slow first paint behind the compositor; UAT needs
  // honest paint evidence, not the browser's smoothing.
  args: ["--no-first-run", "--disable-features=PaintHolding,BackForwardCache"],
  defaultViewport: { width: 1280, height: 800 },
});

let anyFailed = false;
await mkdir(REPORT_DIR, { recursive: true });

for (const suiteFile of suiteFiles) {
  const doc = parse(await readFile(suiteFile, "utf8"));
  const suite = doc.test_suite;
  // Viewport: the suite's declaration, else the desktop default the launch
  // viewport already provides — applied to the page before the first case.
  const suiteViewport = suite.viewport ?? DESKTOP_VIEWPORT;
  const page = await browser.newPage();
  if (suiteViewport.width !== page.viewport().width || suiteViewport.height !== page.viewport().height) {
    await page.setViewport({ width: suiteViewport.width, height: suiteViewport.height });
  }
  const consoleLines = consoleCapture(page);
  const evidenceDir = `${REPORT_DIR}/evidence/${suite.id}`;
  await mkdir(evidenceDir, { recursive: true });

  const caseOutputs = [];
  for (const kase of doc.test_cases) {
    const before = await page.metrics();
    const caseResult = await runCase(page, evidenceDir, kase, suiteViewport);
    const after = await page.metrics();
    caseOutputs.push({ kase, caseResult, before, after });
    if (!caseResult.passed) anyFailed = true;
  }

  const total = caseOutputs.length;
  const passed = caseOutputs.filter((output) => output.caseResult.passed).length;
  const markdown = [
    `# Test Report: ${suite.title}`,
    "",
    `**Suite ID:** ${suite.id}`,
    `**Date:** ${new Date().toISOString()}`,
    "**Mode:** headless (vite harness + system Chrome)",
    `**Viewport:** ${viewportLabel(suiteViewport)}`,
    "",
    "## Summary",
    "",
    "| Total | Passed | Failed |",
    "|-------|--------|--------|",
    `| ${total} | ${passed} | ${total - passed} |`,
    "",
    "## Results",
  ];
  for (const { kase, caseResult, before, after } of caseOutputs) {
    markdown.push(
      "",
      `### ${kase.id}: ${kase.title} — ${caseResult.passed ? "PASSED" : "FAILED"}`,
      "",
      `**Criticality:** ${kase.criticality}`,
      "",
      "| Step | Action | Result | Evidence | Notes |",
      "|------|--------|--------|----------|-------|",
    );
    for (const entry of caseResult.results) {
      const notes = [
        entry.detail,
        ...(entry.checks ?? []).map((check) =>
          `${check.ok ? "✔" : "✖"} ${check.name}${check.detail !== undefined ? ` (${check.detail})` : ""}`,
        ),
      ]
        .filter(Boolean)
        .join(" · ");
      markdown.push(`| ${entry.order} | ${entry.action} | ${entry.pass ? "p" : "f"} | ${entry.evidence || "—"} | ${notes.replaceAll("|", "/")} |`);
    }
    const lastProfile = [...caseResult.results].reverse().find((entry) => entry.profile !== undefined)?.profile;
    if (lastProfile !== undefined) {
      const delta = (name) => (after[name] - before[name]).toFixed(1);
      markdown.push(
        "",
        "**Paint profile:**",
        "",
        "- marks (performance.now, ms): " + JSON.stringify(lastProfile.marks),
        "- paint entries: " + JSON.stringify(lastProfile.paint),
        "- longtasks (first 10): " + JSON.stringify(lastProfile.longtasks.slice(0, 10)),
        `- Chrome metrics Δ across the case: Layout ${delta("LayoutDuration")}ms · Script ${delta("ScriptDuration")}ms · Task ${delta("TaskDuration")}ms`,
      );
    }
  }
  if (consoleLines.length > 0) {
    markdown.push("", "## Console capture", "", ...consoleLines.map((line) => `- ${line}`));
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const reportPath = `${REPORT_DIR}${suite.id}-${stamp}.md`;
  await writeFile(reportPath, markdown.join("\n") + "\n");
  console.log(`uat: ${suite.id} — ${passed}/${total} cases passed; report: ${reportPath.replace(repo + "/", "")}`);

  for (const { kase, caseResult } of caseOutputs) {
    if (caseResult.passed) continue;
    console.error(`uat: FAILED ${kase.id}`);
    for (const entry of caseResult.results) {
      if (entry.pass) continue;
      console.error(`  step ${entry.order} (${entry.action}): ${entry.detail}`);
    }
  }
  await page.close();
}

await browser.close();
harness.stop();
process.exit(anyFailed ? 1 : 0);