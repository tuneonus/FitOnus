/**
 * Shared motion thresholds and physics configs for FitOnus navigation,
 * edge swipe-back gestures, and bottom sheet drag-to-dismiss.
 *
 * All predicate functions are marked 'worklet' so they execute synchronously
 * on the UI thread without crossing the React Native bridge.
 */

export const TAB_SPRING = { damping: 18, stiffness: 320, mass: 0.6 } as const;
export const ICON_PULSE_SPRING = { damping: 14, stiffness: 280, mass: 0.5 } as const;
export const SHEET_SPRING = { damping: 26, stiffness: 320, mass: 0.8 } as const;
export const SNAP_SPRING = { damping: 28, stiffness: 420, mass: 0.5 } as const;
export const TRAIL_SPRING = { damping: 22, stiffness: 320, mass: 0.6 } as const;

/**
 * Calculates continuous tab drag position from horizontal touch coordinate.
 * Tab coordinates are centered within each slot cell across the bar width.
 */
export function getTabDragPosition(x: number, width: number, slots: number): number {
  'worklet';
  if (width <= 0 || slots <= 1) return 0;
  return Math.max(0, Math.min(slots - 1, x / (width / slots) - 0.5));
}

/**
 * Finds the nearest tab slot index from continuous position.
 */
export function nearestTabSlot(position: number, lastSlot: number): number {
  'worklet';
  return Math.max(0, Math.min(lastSlot, Math.round(position)));
}

/**
 * Evaluates whether an edge swipe-back gesture has met the completion threshold.
 * Requires either crossing ~28% of the screen width or a deliberate flick (> 700 px/s).
 */
export function shouldCompleteSwipeBack(
  translationX: number,
  velocityX: number,
  screenWidth: number,
): boolean {
  'worklet';
  if (translationX <= 0) return false;
  return translationX > screenWidth * 0.28 || (translationX >= 40 && velocityX > 700);
}

/**
 * Evaluates whether a sheet pull-down drag has met the dismiss threshold.
 * Requires dragging down > 22% of sheet height or a deliberate downward flick (> 800 px/s).
 */
export function shouldDismissSheet(
  distance: number,
  velocityY: number,
  sheetHeight: number,
): boolean {
  'worklet';
  if (distance <= 0) return false;
  return distance > sheetHeight * 0.22 || (distance >= 35 && velocityY > 800);
}

/** Bottom sheet open (slide up, backdrop fades in) and close (the reverse), in ms. */
export const SHEET_OPEN_MS = 280;
export const SHEET_CLOSE_MS = 220;

/**
 * Backdrop opacity for a sheet dragged `offset` px down from open: fully dim when open, clear once the sheet's own
 * height is off screen, so the backdrop lightens while the sheet is pulled down.
 */
export function sheetBackdropOpacity(offset: number, sheetHeight: number): number {
  'worklet';
  if (sheetHeight <= 0) return offset <= 0 ? 1 : 0;
  return Math.min(1, Math.max(0, 1 - offset / sheetHeight));
}

/**
 * Computes remaining exit animation duration scaled by velocity, clamped for smoothness.
 */
export function screenExitDuration(remaining: number, velocity: number, maxDuration = 240): number {
  'worklet';
  const effectiveVelocity = Math.max(Math.abs(velocity), 1500);
  const calculated = (Math.max(0, remaining) / effectiveVelocity) * 1000;
  return Math.min(Math.max(calculated, 80), maxDuration);
}

/**
 * Continuous tab position for a bar whose slots have different widths (flex weights): each slot's centre maps
 * to its index, and positions between centres interpolate. Used so the sliding highlight follows the finger.
 */
export function getWeightedTabPosition(
  x: number,
  width: number,
  weights: readonly number[],
): number {
  'worklet';
  const count = weights.length;
  if (width <= 0 || count <= 1) return 0;
  let total = 0;
  for (let i = 0; i < count; i++) total += weights[i]!;
  const unit = width / total;
  let start = 0;
  let previousCenter = 0;
  for (let i = 0; i < count; i++) {
    const center = (start + weights[i]! / 2) * unit;
    if (i === 0 && x <= center) return 0;
    if (i > 0 && x < center) return i - 1 + (x - previousCenter) / (center - previousCenter);
    previousCenter = center;
    start += weights[i]!;
  }
  return count - 1;
}

/** Left and right edges of each weighted slot, in points. */
export function weightedSlotEdges(
  width: number,
  weights: readonly number[],
): { lefts: number[]; rights: number[] } {
  let total = 0;
  for (const weight of weights) total += weight;
  const unit = total > 0 ? width / total : 0;
  const lefts: number[] = [];
  const rights: number[] = [];
  let start = 0;
  for (const weight of weights) {
    lefts.push(start * unit);
    start += weight;
    rights.push(start * unit);
  }
  return { lefts, rights };
}

/** TuneStack's pull-down-to-close thresholds: a quarter of the screen, or a deliberate flick. */
export function shouldDismissScreen(distance: number, velocity: number, height: number): boolean {
  'worklet';
  return distance > height * 0.25 || (distance >= 40 && velocity > 1000);
}

export function screenDismissDuration(remaining: number, velocity: number): number {
  'worklet';
  return Math.min((Math.max(remaining, 0) / Math.max(velocity, 2000)) * 1000, 250);
}
