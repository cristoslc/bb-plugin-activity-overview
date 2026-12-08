# Changelog

All notable changes to this project are documented here. Format: Keep-a-Changelog 1.1.0.

Bullet discipline (the What's-new modal reads these, see `.agents/agents-md-detail/release.md`): every bullet opens with a **bold lead sentence** — that sentence, condensed, is the modal item — one bullet per behavior, written Slack-style in one short sentence (at most two beyond the lead); related facets indent two spaces as sub-bullets; published sections are never back-edited.

## [Unreleased]

### Changed

- **Clicking a dot now opens its thread in a split pane beside the board instead of replacing the board.** Zoom past the fit, click a dot, and the thread arrives in a pane to the right while the board stays mounted; clicking a thread that is already open focuses its pane instead of duplicating it, and clicking away or the top-right close control still returns to the fitted view, where dots stay inert so the region-zoom gesture is unchanged.
  - Where the host cannot split, the click never replaces the board: a compact window, a full pane layout with the board focused, and a bb older than 0.50 with no split yet all keep the board in place, and a short notice says why the dot did not open.

### Fixed

- **The Token flow frame now covers the whole Tier-1 column, so no subscription group clips off the bottom.** A column taller than the project stack painted its lower groups outside the artboard — `cove`, `Claude Code`, `Pi` and `atlas` in the default roster — where no scroll could reach them; the frame now ends at whichever stack is taller, and the stage's own scroll brings every group into view.
- **A Token flow group with an active thread no longer renders grey.** The "other" model family's color was the idle ramp's own grey, so a subscription like `synthetic` or `cove` could paint its Tier-1 box and every river grey while the thread burned; grey is now allowed only when every thread in the group is idle or finished and its flow is idle, and a live unattributed group takes an indigo family hue instead.

### Security

- **No dependency carries an open advisory any more, and the one that shipped is patched.** The backend's bundled validator moved to zod 4.6.7, closing a memory-exhaustion parse; every other advisory sat in test-only tooling that never reaches the plugin, so `npm audit` now reports 0 vulnerabilities.

## [0.4.0] - 2026-12-08

### Added

- **Every dot board now has an idle-visibility slider keyed to named duration bounds.** The shared filters card on the Board, Unit treemap, and Strip tiles steps through No idle → <8 h → <24 h → <7 d → <30 d → <90 d → All Idle — an intermediate tick shows the idle threads under its bound, sliding down hides the dimmest (oldest) first, and hidden threads leave the layout entirely (the view re-packs, totals and the legend re-scale) while hot threads are never hidden; one shared stop answers the same roster question on every board.
- **The dot boards now share the Token flow tab's project filter.** The filters card's project input — the same state Token flow's toolbar input binds — matches a project's name or id as a trimmed, case-insensitive substring; a miss vanishes whole from every dot board with all totals re-scaling to the visible set, and a count shows the matched share while the filter is active.
- **Hovering a thread dot now shows a card with the full thread title and the end of its conversation.** The card replaces the bare browser tooltip and says who spoke last, or states plainly that the thread has no conversation yet, so an unfamiliar dot can be identified without opening it. The card replaces the bare browser tooltip and says who spoke last, or states plainly that the thread has no conversation yet, so an unfamiliar dot can be identified without opening it.
- **A Working dot's pulse now tracks how fast the thread is burning tokens.** The blink period follows the thread's measured token rate, so a thread consuming 10× the tokens pulses 10× as fast; a thread with a rate that cannot be measured yet keeps the original pulse, and one measured at zero holds the slowest blink rather than freezing or strobing.
- **Clicking a thread dot while zoomed in now opens that thread in bb's default view.** Zoom past the fit (or focus a project) and every dot becomes a control: clicking one opens its thread, and clicking away — or the new top-right close control — returns to the fitted view, where dots stay inert so the region-zoom gesture is unchanged.
- **The Token flow tab is now a swimlane flow-control stack.** Projects pile vertically, one wide row each; expanding a row tiles its status tiers across the width (Working, Needs You, Unread, Idle, left to right, hottest threads first), so the runaway thread is always the top row of the Working lane, and every card's river fans out of that project's single mouth.
  - Threads nest inside their parent's card, recursing to a grandchild and stopping there; a collapsed parent's river carries its whole subtree's flow, marked `Σ … tok/min`, and drops to its own flow once expanded (its bar and total keep the subtree sum), so a set that disaggregates stops reading as one wide river.
  - Each lane scrolls on its own; a collapsed row shows tokens, live tok/min, thread/working counts, the provider-mix strip, and the hottest thread's burn sparkline; rivers paint in front of the cards, translucent, with white beads for live activity.
  - The `flow` RPC was unchanged by that port — same totals, same sampled burn buckets, same live `FLOW_CHANGED` push.
- **The Token flow tab's left tier is now a stack of nested provider/model boxes.** The ACP provider is the outer box and each subscription-and-model pair (say `synthetic / hf:zai-org/GLM-5.3-Flash`) is an inner box, with every box's height encoding active token flow — tokens per minute over the last 10 intervals, so the hottest model is the tallest box and a quiet one never shrinks below a legible floor.
  - A toggle in the view chrome swaps Tier 1 to the ACP provider with Tier 2 as the subscription-and-model pair, re-cutting the same roster by the agent that ran it.
  - The `flow` RPC now carries each thread's ACP provider id (`agentProvider`), the Tier-1 key in provider mode; the server reads it from `threads.list`'s `providerId`.

- **The Token flow tab's project stack is now filterable by project.** A toolbar text filter matches a project's name or id (trimmed, case-insensitive; empty shows all); a project that misses vanishes from the stack — never greyed out — and the whole layout (spine boxes, rivers, totals, the tok/min readout) re-scales to the visible set, with a "No projects match …" note and a clear control when nothing does.

### Changed

- **Token flow rivers now draw an honest shape between measurements, and the burn history covers the full hour again.** The sampled context source only moves at turn boundaries, so a whole turn's growth piled into one fat newest bucket of the burn profile while the sample ring's single cap let the older part of the hour window go flat.
  - Each measured delta now spreads at an assumed-constant rate across the elapsed time between its two readings — totals stay exactly the measured values, only their distribution in time is assumed, and the Token flow legend says burn is interpolated between measurements.
  - The sample ring segments into a dense newest-10-minutes plus a coarse 30-second tail under one per-thread cap (no new sampling timer), so the full hour stays covered at bounded memory.
  - The working-dot pulse is untouched: it keeps strictly measured rates.
- **The floating chrome is now a four-layer control surface on every dot board.** The tiers stack the same way on the Board, Unit treemap, and Strip tiles — choose rendering (the tab bar), choose filters (the shared idle-slider and project-filter card), render-specific controls (the zoom band), then the rendering itself — and the map's fit box reserves the filters card's measured height at desktop widths too, so nothing hides under the new tier; Token flow keeps its own toolbar, whose filter input now binds the shared query.
- **The Unit treemap now opens as a full-fill status mosaic and switches to dots only when you zoom in.** At the fitted view each thread's status color fills its treemap slot edge to edge — idle threads keeping their age-grey fade — so dominance reads as one color mosaic; zooming past the same 1.2× threshold that makes dots clickable swaps the tiles back to dots, and fitting again swaps them back.
- **The Token flow stack now puts the currently-active project on top.** Rows re-sort by the shown live token rate (the row's tok/min), ties breaking by last activity and then total tokens, so the project burning right now leads the stack instead of the one holding the most stored tokens; rows re-order only on flow refreshes, riding the existing animation.
- **The Token flow tab now opens grouped by subscription.** Tier 1's default axis flips from the ACP provider to the subscription the model rides — a model with no subscription stands in under its ACP provider's label — with the bare model as Tier 2; the toggle's other half, now labelled "ACP provider", re-cuts the column by provider with the subscription-and-model pairs inside.
- **The Board opens at the same size as the Unit treemap now.** Its shelves grow to fill the chrome-free fit box (solving for the largest slot scale whose pack still fits the height, capped at 2×), so the opening camera lands at 1× instead of leaving unused viewport; a one- or two-project roster stays capped rather than ballooning into a poster.
- **Every treemap project shows its title at every zoom and pan.** Titles moved to a screen-space layer drawn at a fixed size and decoupled from the camera, one chip per visible project seated without overlap — small projects are labeled at fit and no title shrinks away when the camera zooms out.

### Fixed

- **The treemap's idle-visibility slider is usable at phone widths now.** Narrow panels (the threshold is ~660px, so narrow desktop sidebars are in on it too) stack the floating chrome into one bottom column — legend, then the slider, then the corner zoom controls — and the map's fit box reserves the column's measured height, so the legend no longer paints over the slider's track and no tile or label hides under the band; desktop keeps the floating layout, and the slider keeps its grey-ramp stops, dimmest-first order, and keyboard use (arrow keys move the stop).
- **The hover card no longer overhangs the panel edge by its own padding.** The card's laid-out width was its content width while the seat math clamped against that same constant, so a card pushed to the right edge painted 26px past the panel and clipped; the card is border-box now, so the painted width is the width the seat math assumes.
- **Theme colors now paint as declared: the stylesheet no longer silently loses declarations.** The theme blocks ended tint lines with `//` comments, which are not CSS — the parser discarded the declaration chain that followed them, so light mode never had `--attn-error` (error marks painted transparent), the family-tint palette collapsed to its first hue, and the dark block lost its idle-ink override; the comments are real CSS comments now, so error red, all six family tints, and the dark age ramp reach the page.
- **A thread that is barely burning now reads "quiet" instead of a misleading "0 tok/min".** A live rate under one whole token per minute was rounded for display, so a running thread looked dead and its group head read `Σ 0 tok/min`; the flow view now says "quiet" and keeps showing the token total, while a thread with a real burn still shows its tok/min and animates.
- **The provider-to-project rivers now read as rivers, not hairlines.** The spine fed each project row with a thin stub capped at a few pixels, so only the project-to-card half of a path animated; the provider segment now gets the same treatment as the card segment, a filled provider-colored band sized by that provider's flow in the project, translucent, with beads drifting whenever that segment is live.
- **A running thread under a non-running parent now shows up in the Working lane.** Threads were only ever drawn inside their parent's card, so a running child of an idle or waiting thread never reached the Working lane: the row reported working threads while the lane looked empty and nothing animated. A child now stays nested only when it shares its parent's lane; otherwise it is promoted to its own lane's top level, and each lane's header count matches the cards it draws.
- **A camera saved while the roster was a different shape no longer hides the fitted opening.** The store now stamps each camera with the world dimensions it was captured on, and a restore whose world no longer matches is discarded, so the Board opens at the treemap's size again after the world changes.
- **The Board no longer opens off-centre on a first load.** The panel's first world was its pre-measurement placeholder, so the opening fit was computed before the panel was measured and the roster sat pushed to one side until a tab switch; the opening now waits for the measured panel and re-fits as the world settles, and a stale stored camera can no longer win over it.
- **The Board no longer re-reports its world every render.** Its model rebuilds against a fresh clock on each pass, so equal-but-new bounds kept re-entering the page and re-rendering it; the report is now deduped by value, ending the update loop the zoomed-in camera work exposed.

## [0.3.0] - 2026-10-18

### Removed

- **The Agent lanes, Activity flow and Token flow tabs are gone.** The panel keeps the three aggregate dot views (Board, Unit treemap, Strip tiles); the backend whose sole job was serving the flow and token-flow RPCs was removed with them, so the plugin is now frontend-only.

### Added

- **Every view color now follows bb's theme — light and dark.** All colors are plugin tokens in `views/theme.ts`, declared light-first with dark overrides under bb's `.dark` ancestor; ink, surface and line tokens derive from bb's own CSS custom properties (with standalone fallbacks), so custom bb themes recolor the views for free. The idle age ramp mixes muted ink into the stage (theme-relative fade), and the family tint previews got pastel light-mode variants of the same six hues.
- **The Activity Overview panel now has a What's-new surface.** A gift button sits in the tab bar, always present, pulsing after every update until opened; it opens a modal listing the changelog's condensed entries and marks the version seen. The feed, the dev-build pulse keying to the [Unreleased] group's content, and the empty-group silence all derive from this file at test/build time — the changelog is the single source of truth.
- **Clicking a project in the Unit treemap now zooms it to fill the view.** Tapping away or hitting fit restores the full board. While zoomed in, hovering a project previews one soft background tint per thread family, with press-and-hold standing in on touch devices.

### Fixed

- **Zooming no longer slides cards under the top nav.** The vertical pan clamp keeps the floating tab bar's margin clear, so project titles stay readable at every zoom level.
- **Family tint previews are actually visible now.** The per-family background slots render at full opacity instead of half-transparent over the same-key region fill, which read as no highlight at all.
  - The six tint hues were pulled far enough from the card fill to read at a glance in both themes — saturated deep blocks on dark, pigmented pastels on light — while status dots keep their legibility on top.
- **Fit, restore and the pan clamps survive any tab interaction.** The views' world size is cached per tab, so re-clicking the active tab or racing a remount can no longer null the world — the bug that no-opped the camera's fit/restore and let zoomed content slide under the top nav mid-session.

## [0.2.0] - 2026-10-05

### Added

- **The Activity Overview nav panel arrived with three live tabs** (Board, Unit treemap, Strip tiles), ported from the prototype generators. The plugin scaffolded as a BB plugin at 0.1.0.
- **A fourth tab, Agent lanes**, shows the thread-family tree as edge-less lane rows — a dot per thread, indent per depth level, project regions.
- **A fifth tab, Activity flow**, is the dive view: project → thread → turn → work, served by the new stateless `shape` RPC whose backend builds from live turn timelines.
- **Activity flow rebuilt from nested lists into an Agent Graph-style tidy tree** — node cards in depth columns, dashed bezier connectors, chevron folds, a status legend with counts, click-for-details in the footer, and double-click to open the thread.
- **Activity flow gained fold scopes and filters.** Clicking a project or thread focuses its subtree (toolbar breadcrumb All / project / thread climbs back out); turn and step chevrons only exist inside a scope; footer legend counts are solo status-filter chips (click to show only that status, again to reset); "Active only" stays as the idle-excluding preset.
- **Every tab moved onto a map-style interface.** A full-bleed pan/zoom world layer carries drag pan, wheel zoom 0.2×–5× around the cursor, floating ⤢/+/− controls, and chrome-free fit-box openings with margin clamping, under floating chrome: tabs top-left, legend bottom-left, flow toolbar top-right, flow footer bottom. The treemap fills the fit box exactly, Board and Strip tiles rescale (capped 2×) and re-shelve to fill the fit-box height, and Activity flow opens at a legible contain-width scale centered on its root card, re-centering on scope/filter changes.
- **The last camera now survives bb forward/back.** The last-visited tab and each tab's last camera (zoom and pan) persist in the session store (`activity-overview:camera`), so returning to the panel reopens exactly where the operator left it, with stale transforms clamped against the live viewport.

### Fixed

- **The Activity flow loading spinner is actually visible now.** It uses inline styles over a plugin-local `attn-spin` keyframes rule instead of host-compiled tailwind classes, which the host's CSS did not include for plugin content.

### Changed

- **Views reflow to the measured panel width** instead of packing into a fixed 1120px stage that forced horizontal scrolling.
- **Board one-dot cards are at least 120px wide** (wider slot grids), so short project names no longer truncate to a few characters.
- **The legend now shows per-status counts** with label sizes and contrast bumped (treemap labels 10px #98a8b6, board/tile labels 11px #9fb4c8).
- **Thread timestamps aligned to the SDK's epoch-number types**, leaving `tsc --noEmit` clean.
