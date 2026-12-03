function parseTimestampMs(timestamp: unknown): number {
  if (timestamp == null || timestamp === "") {
    return Number.NEGATIVE_INFINITY;
  }
  if (timestamp instanceof Date) {
    const ms = timestamp.getTime();
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  }
  if (typeof timestamp === "string" || typeof timestamp === "number") {
    const ms = new Date(timestamp).getTime();
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  }
  return Number.NEGATIVE_INFINITY;
}

/**
 * Returns a new array of tracking events sorted newest-first by timestamp.
 * Preserves relative input order on ties and places invalid/missing timestamps last.
 */
export function sortTrackingHistoryNewestFirst<T>(
  events: readonly T[] | null | undefined
): T[] {
  if (!Array.isArray(events) || events.length === 0) {
    return [];
  }

  return events
    .map((event, index) => ({
      event,
      index,
      timeMs: parseTimestampMs(
        (event as { timestamp?: unknown } | null | undefined)?.timestamp
      ),
    }))
    .sort((a, b) => {
      if (a.timeMs !== b.timeMs) {
        return b.timeMs > a.timeMs ? 1 : -1;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.event);
}
