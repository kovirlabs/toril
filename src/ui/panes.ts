// Pane layout state — pure, no DOM and no IPC (the `sync.ts` / `paths.ts` pattern).
//
// The workspace is three grid columns: sidebar | main | rail. The rail is a
// *tabbed* container — Outline and History are alternatives, never simultaneous
// — so chrome is bounded at one rail width regardless of how many panels exist.
// That bound is the whole point: two independent rails cost 460px, which leaves
// a 1280px-wide window less than the editor's 720px measure.
//
// Everything here is a value transform, so the interesting behaviour (toggle
// semantics, restore clamping, legacy migration) is gated headlessly in
// `tests/panes.test.ts` and only the DOM glue needs a running window (§8).

import type { Settings } from "../ipc";

/** Which panel the single right-hand rail is currently showing. */
export type RailTab = "outline" | "history" | "search";

/** Every rail tab, so restoring a persisted value validates rather than guesses. */
const RAIL_TABS: readonly RailTab[] = ["outline", "history", "search"];

/** Whether `value` names a rail tab. */
export function isRailTab(value: unknown): value is RailTab {
  return RAIL_TABS.includes(value as RailTab);
}

/** A persisted rail tab, or `outline` if the file says something we do not know. */
export function toRailTab(value: unknown): RailTab {
  return isRailTab(value) ? value : "outline";
}

/**
 * Pane state.
 *
 * `sidebarWidth` / `railWidth` are the widths the user *chose*, not the widths
 * currently on screen. What fits is derived per render by {@link effectiveWidths}
 * against the live viewport.
 *
 * Keeping those separate is load-bearing. When they were one field, narrowing
 * the window shrank the stored value, widening it again never restored it, and
 * the next session save wrote the shrunken number over the user's preference —
 * so a moment at a small window size permanently destroyed their layout.
 */
export interface PaneState {
  sidebarVisible: boolean;
  sidebarWidth: number;
  railVisible: boolean;
  railWidth: number;
  railTab: RailTab;
  /**
   * Which side pane the user reached for most recently. Only consulted on a
   * window too narrow for both — see {@link effectiveLayout}.
   */
  lastOpened: PaneName;
}

export type PaneName = "sidebar" | "rail";

/** What the layout actually renders, once the window has had its say. */
export interface EffectiveLayout {
  sidebarVisible: boolean;
  railVisible: boolean;
  sidebarWidth: number;
  railWidth: number;
}

/**
 * Width bounds per pane. `max` is an upper bound on the *preference*; the
 * viewport clamp in {@link clampWidth} applies on top of it, so a width saved
 * on a 4K monitor cannot swallow a Surface Pro's window.
 */
export const PANE_LIMITS = {
  sidebar: { min: 160, max: 480, preferred: 240 },
  rail: { min: 180, max: 420, preferred: 260 },
} as const;

/** Share of the viewport a single pane may never exceed, however it was saved. */
const MAX_VIEWPORT_SHARE = 0.4;

/**
 * Width the editor column must keep. Below roughly this, the writing surface
 * stops being one — and the entire point of the tabbed rail was to stop chrome
 * from eating the measure.
 *
 * This is a *combined* bound, and it is not implied by the per-pane clamp above:
 * two panes can each honour the 40% rule and still take 70% of the window
 * between them.
 */
const MIN_MAIN_WIDTH = 480;

/**
 * Below this, the window cannot hold both side panes *and* a usable editor:
 * two minimum-width panes plus the editor's minimum. Rather than shrink
 * everything into uselessness, only one side pane shows at a time — the
 * tablet-style behaviour.
 *
 * Derived from the same numbers as everything else, so changing a pane minimum
 * cannot leave this threshold quietly wrong.
 */
export const EXCLUSIVE_BELOW = PANE_LIMITS.sidebar.min + PANE_LIMITS.rail.min + MIN_MAIN_WIDTH;

export function defaultPaneState(): PaneState {
  return {
    sidebarVisible: true,
    sidebarWidth: PANE_LIMITS.sidebar.preferred,
    railVisible: true,
    railWidth: PANE_LIMITS.rail.preferred,
    railTab: "outline",
    lastOpened: "sidebar",
  };
}

/**
 * Clamp a width to its pane's bounds and to a share of the viewport.
 *
 * A non-finite width (corrupt settings, a NaN from a bad drag) falls back to the
 * preferred width rather than propagating NaN into a grid template, where it
 * would silently collapse the column.
 */
export function clampWidth(
  width: number,
  limits: { min: number; max: number; preferred: number },
  viewportWidth: number,
  /** Space already spoken for by the sibling pane, during a live drag. */
  reserved = 0,
): number {
  if (!Number.isFinite(width)) return limits.preferred;
  const viewportCap = Number.isFinite(viewportWidth)
    ? Math.floor(viewportWidth * MAX_VIEWPORT_SHARE)
    : limits.max;
  const mainCap = Number.isFinite(viewportWidth)
    ? Math.floor(viewportWidth - reserved - MIN_MAIN_WIDTH)
    : limits.max;
  // Both caps can fall below `min` on a very narrow window; the pane's own
  // minimum wins there, because a 60px sidebar is worse than a tight one.
  const upper = Math.max(limits.min, Math.min(limits.max, viewportCap, mainCap));
  return Math.round(Math.min(upper, Math.max(limits.min, width)));
}

/**
 * What the layout renders right now, given the window we actually have.
 *
 * **Derived, never stored** — the same discipline as widths, for the same
 * reason. A narrow window must not *edit* what the user chose, or widening it
 * again would never give their layout back.
 *
 * Two rules, in order:
 *
 * 1. Below {@link EXCLUSIVE_BELOW} the window cannot hold both side panes and a
 *    usable editor, so only the most recently opened one shows. The other stays
 *    open in state and reappears when there is room.
 * 2. Whatever is left on screen is shrunk proportionally until the editor keeps
 *    {@link MIN_MAIN_WIDTH}. Two panes can each honour the 40%-of-viewport clamp
 *    and still take 70% between them, so the combined budget needs its own pass.
 */
export function effectiveLayout(state: PaneState, viewportWidth: number): EffectiveLayout {
  let sidebarVisible = state.sidebarVisible;
  let railVisible = state.railVisible;

  if (Number.isFinite(viewportWidth) && viewportWidth < EXCLUSIVE_BELOW) {
    if (sidebarVisible && railVisible) {
      if (state.lastOpened === "rail") sidebarVisible = false;
      else railVisible = false;
    }
  }

  const sidebarWidth = clampWidth(state.sidebarWidth, PANE_LIMITS.sidebar, viewportWidth);
  const railWidth = clampWidth(state.railWidth, PANE_LIMITS.rail, viewportWidth);
  if (!Number.isFinite(viewportWidth)) {
    return { sidebarVisible, railVisible, sidebarWidth, railWidth };
  }

  const onScreen = (sidebarVisible ? sidebarWidth : 0) + (railVisible ? railWidth : 0);
  const budget = viewportWidth - MIN_MAIN_WIDTH;
  if (onScreen <= budget || onScreen === 0) {
    return { sidebarVisible, railVisible, sidebarWidth, railWidth };
  }

  const scale = budget / onScreen;
  return {
    sidebarVisible,
    railVisible,
    sidebarWidth: sidebarVisible
      ? Math.max(PANE_LIMITS.sidebar.min, Math.round(sidebarWidth * scale))
      : sidebarWidth,
    railWidth: railVisible
      ? Math.max(PANE_LIMITS.rail.min, Math.round(railWidth * scale))
      : railWidth,
  };
}

/** Collapse/expand the sidebar. Width is preserved across the toggle. */
export function toggleSidebar(state: PaneState): PaneState {
  const sidebarVisible = !state.sidebarVisible;
  // Opening a pane makes it the one that wins on a narrow window. The other
  // pane's *stored* visibility is untouched, so widening brings it back.
  return { ...state, sidebarVisible, lastOpened: sidebarVisible ? "sidebar" : state.lastOpened };
}

/**
 * Activate a rail tab. The three cases are what makes the tabbed rail feel like
 * the two independent toggles it replaces:
 *
 * - rail closed            → open it on `tab`
 * - rail open, other tab   → switch to `tab` (chrome width does not change)
 * - rail open, same tab    → close it (so ≡ still reads as a toggle)
 */
export function selectRailTab(state: PaneState, tab: RailTab): PaneState {
  if (!state.railVisible) {
    return { ...state, railVisible: true, railTab: tab, lastOpened: "rail" };
  }
  if (state.railTab !== tab) return { ...state, railTab: tab, lastOpened: "rail" };
  return { ...state, railVisible: false };
}

/** Close the rail without changing which tab it will reopen on. */
export function hideRail(state: PaneState): PaneState {
  return { ...state, railVisible: false };
}

export function setSidebarWidth(state: PaneState, width: number, viewportWidth: number): PaneState {
  const reserved = state.railVisible ? state.railWidth : 0;
  return {
    ...state,
    sidebarWidth: clampWidth(width, PANE_LIMITS.sidebar, viewportWidth, reserved),
  };
}

export function setRailWidth(state: PaneState, width: number, viewportWidth: number): PaneState {
  const reserved = state.sidebarVisible ? state.sidebarWidth : 0;
  return { ...state, railWidth: clampWidth(width, PANE_LIMITS.rail, viewportWidth, reserved) };
}

/**
 * Rebuild pane state from persisted settings.
 *
 * Handles the migration from the two-rail era: `outline_visible` and
 * `history_visible` were independent booleans, and both could be true. There is
 * no honest way to preserve "both open" in a tabbed rail, so the tie resolves to
 * Outline — deterministic, and documented in the design rather than left to
 * whichever branch happened to run last.
 */
export function restorePaneState(settings: Settings, _viewportWidth?: number): PaneState {
  const base = defaultPaneState();

  // Sanitized against the panes' own bounds only — never the window. These are
  // the widths the user *chose*; what fits is `effectiveLayout`'s job at render
  // (rule 6, §12b). Clamping here against the window at launch stored the
  // squeezed result, and the next session save wrote it over the preference:
  // starting Toril in a narrow window — or minimized, where the viewport reads
  // 0 — permanently shrank both panes to their minimums. (Found by measuring
  // the dev harness after it loaded in a hidden pane.)
  const sidebarVisible = settings.sidebar_visible ?? base.sidebarVisible;
  const sidebarWidth = clampWidth(
    settings.sidebar_width ?? base.sidebarWidth,
    PANE_LIMITS.sidebar,
    Number.POSITIVE_INFINITY,
  );
  const railWidth = clampWidth(
    settings.rail_width ?? base.railWidth,
    PANE_LIMITS.rail,
    Number.POSITIVE_INFINITY,
  );

  // Prefer the new fields; fall back to the legacy pair only when the rail has
  // never been persisted, so a post-migration "rail closed" is not overridden by
  // a stale `outline_visible: true` that no longer gets written.
  if (settings.rail_visible !== null && settings.rail_visible !== undefined) {
    return {
      sidebarVisible,
      sidebarWidth,
      railVisible: settings.rail_visible,
      railWidth,
      railTab: toRailTab(settings.rail_tab),
      lastOpened: base.lastOpened,
    };
  }

  const legacyOutline = settings.outline_visible ?? true;
  const legacyHistory = settings.history_visible ?? false;
  return {
    sidebarVisible,
    sidebarWidth,
    railVisible: legacyOutline || legacyHistory,
    railWidth,
    railTab: legacyOutline ? "outline" : legacyHistory ? "history" : "outline",
    lastOpened: base.lastOpened,
  };
}

/**
 * The persisted projection of pane state. Legacy `outline_visible` /
 * `history_visible` are deliberately **not** written back: they are read once at
 * migration and then go stale, which is what lets the fallback above stay
 * one-directional.
 */
export function toSettingsPatch(
  state: PaneState,
): Pick<
  Settings,
  "sidebar_visible" | "sidebar_width" | "rail_visible" | "rail_width" | "rail_tab"
> {
  return {
    sidebar_visible: state.sidebarVisible,
    sidebar_width: state.sidebarWidth,
    rail_visible: state.railVisible,
    rail_width: state.railWidth,
    rail_tab: state.railTab,
  };
}

/**
 * The CSS custom properties the grid reads, for the current viewport.
 *
 * A hidden pane still reports a width: collapsing zeroes the pane's own width in
 * CSS, so the variable survives to animate back out on expand.
 */
export function paneCssVars(state: PaneState, viewportWidth: number): Record<string, string> {
  const { sidebarWidth, railWidth } = effectiveLayout(state, viewportWidth);
  return {
    "--sidebar-w": `${sidebarWidth}px`,
    "--rail-w": `${railWidth}px`,
  };
}
