// Small statistics helpers for the research reports. No external libraries,
// so every formula can be read and explained in the thesis.

export function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// Percentile with linear interpolation between neighbours (p = 0..100). p = 50 is the median.
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const lowerValue = sorted[lower] ?? 0;
  const upperValue = sorted[upper] ?? 0;
  return lowerValue + (upperValue - lowerValue) * (position - lower);
}

export function median(values: number[]): number | null {
  return percentile(values, 50);
}

// Sample standard deviation (n - 1)
export function standardDeviation(values: number[]): number | null {
  const average = mean(values);
  if (average === null || values.length < 2) return null;
  const squared = values.reduce((sum, value) => sum + (value - average) ** 2, 0);
  return Math.sqrt(squared / (values.length - 1));
}

export interface Interval {
  low: number;
  high: number;
}

// 95% Wilson score interval for a proportion (successes out of total).
// Better than "p ± 1.96·sqrt(p(1-p)/n)" for small samples and for values near 0% or 100%.
export function wilsonInterval(successes: number, total: number, z = 1.96): Interval | null {
  if (total === 0) return null;
  const p = successes / total;
  const denominator = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

// Deterministic random numbers (mulberry32), so a report run twice gives the same intervals
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 95% bootstrap interval for the mean: resample the values with replacement many times
// and take the 2.5th and 97.5th percentiles of the resampled means.
export function bootstrapMeanInterval(values: number[], iterations = 2000, seed = 42): Interval | null {
  if (values.length === 0) return null;
  const random = seededRandom(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < values.length; j++) sum += values[Math.floor(random() * values.length)] ?? 0;
    means.push(sum / values.length);
  }
  return { low: percentile(means, 2.5) ?? 0, high: percentile(means, 97.5) ?? 0 };
}

// Cluster bootstrap: like bootstrapMeanInterval, but resamples whole clusters (e.g. all runs of one
// scenario) instead of single values. Repetitions of the same scenario are correlated, so treating
// them as independent would make the interval too narrow.
export function clusterBootstrapMeanInterval(clusters: number[][], iterations = 2000, seed = 42): Interval | null {
  const nonEmpty = clusters.filter((cluster) => cluster.length > 0);
  if (nonEmpty.length === 0) return null;
  const random = seededRandom(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    let count = 0;
    for (let j = 0; j < nonEmpty.length; j++) {
      const cluster = nonEmpty[Math.floor(random() * nonEmpty.length)] ?? [];
      for (const value of cluster) sum += value;
      count += cluster.length;
    }
    means.push(sum / count);
  }
  return { low: percentile(means, 2.5) ?? 0, high: percentile(means, 97.5) ?? 0 };
}

// Groups items by a text key, keeping the order in which keys first appear
export function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
