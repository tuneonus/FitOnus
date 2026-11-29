export const MAX_LATENCY_SAMPLES = 256;

export interface LatencySummary {
  readonly count: number;
  readonly windowSize: number;
  readonly avgMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
}

/**
 * Compute linear-interpolated percentile over a pre-sorted slice of non-negative values.
 */
export function computePercentile(sortedValues: readonly number[], pct: number): number {
  if (sortedValues.length === 0) return 0;
  if (sortedValues.length === 1) return Math.round(sortedValues[0]! * 1000) / 1000;
  const clampedPct = Math.min(100, Math.max(0, pct));
  const pos = (clampedPct / 100) * (sortedValues.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return Math.round(sortedValues[lo]! * 1000) / 1000;
  const weight = pos - lo;
  const val = sortedValues[lo]! * (1 - weight) + sortedValues[hi]! * weight;
  return Math.round(val * 1000) / 1000;
}

/**
 * Bounded circular-buffer latency window tracking lifetime count/avg/max plus recent-window percentiles.
 */
export class LatencyWindow {
  private readonly samples: number[] = [];
  private writeIndex = 0;
  private totalCount = 0;
  private totalSum = 0;
  private maxVal = 0;

  constructor(private readonly maxSamples = MAX_LATENCY_SAMPLES) {}

  add(valueMs: number): void {
    const safeVal = Number.isFinite(valueMs) ? Math.max(0, valueMs) : 0;
    if (this.samples.length < this.maxSamples) {
      this.samples.push(safeVal);
    } else {
      this.samples[this.writeIndex] = safeVal;
      this.writeIndex = (this.writeIndex + 1) % this.maxSamples;
    }
    this.totalCount += 1;
    this.totalSum += safeVal;
    if (safeVal > this.maxVal) this.maxVal = safeVal;
  }

  summary(): LatencySummary {
    const sorted = [...this.samples].sort((a, b) => a - b);
    return {
      count: this.totalCount,
      windowSize: sorted.length,
      avgMs: this.totalCount > 0 ? Math.round((this.totalSum / this.totalCount) * 1000) / 1000 : 0,
      p50Ms: computePercentile(sorted, 50),
      p95Ms: computePercentile(sorted, 95),
      p99Ms: computePercentile(sorted, 99),
      maxMs: Math.round(this.maxVal * 1000) / 1000,
    };
  }
}
