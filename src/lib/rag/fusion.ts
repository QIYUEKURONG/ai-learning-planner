export function fuseRanks(lists: string[][], limit = 15, report?: (scores: [string, number][]) => void) {
  const scores = new Map<string, number>();
  for (const list of lists) {
    [...new Set(list)].forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (61 + index));
    });
  }
  const sorted = [...scores].sort((left, right) => right[1] - left[1]);
  report?.(sorted);
  return sorted.slice(0, limit).map(([id]) => id);
}
