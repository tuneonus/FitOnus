/**
 * Scroll-driven hide/show rules for the bottom tab bar, ported from TuneStack's TabBarScroll.
 *
 * The bar follows the finger directly while scrolling (`hidden` runs 0 → 1 over the bar's travel distance),
 * then settles to fully shown or fully hidden when the drag or momentum ends. It always shows near the top
 * of the content and when the user reaches the bottom of the list.
 *
 * Every function is a worklet so the scroll handler runs them on the UI thread.
 */

/** The bar stays shown until the content has scrolled this far. */
export const TAB_BAR_HIDE_AFTER = 40;
/** Reaching within this distance of the content's end reveals the bar again. */
export const TAB_BAR_BOTTOM_REVEAL = 24;
/** Travel in one direction needed before the release target follows that direction. */
export const TAB_BAR_DIRECTION_MIN_TRAVEL = 8;
/** Duration of the release settle and of the reveal on navigation. */
export const TAB_BAR_SETTLE_DURATION = 180;
/** Fallback travel distance until the bar has been measured. */
export const TAB_BAR_DEFAULT_TRAVEL = 140;

/** Clamps elastic (overscroll) offsets to the real content range. */
export function clampScrollOffset(
  offsetY: number,
  contentHeight: number,
  viewportHeight: number,
): { y: number; maxY: number } {
  'worklet';
  const maxY = Math.max(0, contentHeight - viewportHeight);
  return { y: Math.max(0, Math.min(offsetY, maxY)), maxY };
}

/**
 * True when the bar must be fully shown regardless of finger movement: at the top, while scrolling down
 * inside the top threshold, on reaching the end of stable content, or when reduced motion is on.
 */
export function shouldLockTabBarShown(params: {
  y: number;
  delta: number;
  maxY: number;
  contentStable: boolean;
  reducedMotion: boolean;
}): boolean {
  'worklet';
  const { y, delta, maxY, contentStable, reducedMotion } = params;
  if (reducedMotion || y <= 0 || (y <= TAB_BAR_HIDE_AFTER && delta > 0)) return true;
  return delta > 0 && contentStable && y >= maxY - TAB_BAR_BOTTOM_REVEAL;
}

/** Accumulates scroll travel in the current direction; a direction change restarts the run. */
export function nextDirectionRun(run: number, delta: number): number {
  'worklet';
  return delta > 0 === run > 0 ? run + delta : delta;
}

/** The bar's position after following one scroll step: down hides, up reveals, 1:1 with the finger. */
export function followTabBarHidden(hidden: number, delta: number, travelDistance: number): number {
  'worklet';
  return Math.max(0, Math.min(1, hidden + delta / Math.max(1, travelDistance)));
}

/** Where the bar settles when a drag or momentum scroll ends. */
export function tabBarSettleTarget(y: number, snapTarget: number, reducedMotion: boolean): number {
  'worklet';
  return reducedMotion || y <= TAB_BAR_HIDE_AFTER ? 0 : snapTarget;
}
