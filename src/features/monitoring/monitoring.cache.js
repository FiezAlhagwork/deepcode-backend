/**
 * Small in-memory TTL cache for upstream sources (one Node process on the
 * VPS, so in-memory is enough — nothing here needs to survive a restart).
 *
 * `get(key, fetcher)` always resolves, never rejects, to one of:
 * - `{ value, stale: false, fetchedAt }` — fresh data
 * - `{ value, stale: true, fetchedAt, lastSuccessAt, error }` — the latest
 *   fetch failed; `value` is the last good one
 * - `{ error }` — the fetch failed and there was never a good value
 *
 * Every outcome (failures included) is reused for `ttlMs`, so a down
 * upstream isn't hit on every request. Concurrent callers during a fetch
 * share the same in-flight promise.
 */
export const createTtlCache = ({ ttlMs, now = () => Date.now() }) => {
  const entries = new Map();

  const load = async (key, fetcher) => {
    const entry = entries.get(key);

    try {
      const value = await fetcher();
      const fetchedAt = now();
      entry.result = { value, stale: false, fetchedAt };
      entry.lastGood = { value, fetchedAt };
    } catch (error) {
      const reason = error?.reason ?? "fetch_failed";
      entry.result = entry.lastGood
        ? {
            value: entry.lastGood.value,
            stale: true,
            fetchedAt: entry.lastGood.fetchedAt,
            lastSuccessAt: entry.lastGood.fetchedAt,
            error: reason,
          }
        : { error: reason };
    } finally {
      entry.checkedAt = now();
    }

    return entry.result;
  };

  const get = (key, fetcher) => {
    if (!entries.has(key)) {
      entries.set(key, { result: null, lastGood: null, checkedAt: 0, inFlight: null });
    }
    const entry = entries.get(key);

    if (entry.inFlight) return entry.inFlight;
    if (entry.result && now() - entry.checkedAt < ttlMs) return Promise.resolve(entry.result);

    // Cleared from a `.finally` (always async) rather than inside `load`, so
    // it can't be reset before this assignment even if `fetcher` throws
    // synchronously.
    const pending = load(key, fetcher).finally(() => {
      entry.inFlight = null;
    });
    entry.inFlight = pending;
    return pending;
  };

  /** The latest result if it's younger than `maxAgeMs` — never fetches. */
  const peek = (key, maxAgeMs) => {
    const entry = entries.get(key);
    return entry?.result && now() - entry.checkedAt < maxAgeMs ? entry.result : null;
  };

  const clear = () => entries.clear();

  return { get, peek, clear };
};
