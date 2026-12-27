import { FAILS_BEFORE_DOWN, STALE_AFTER_MS } from "./monitoring.config.js";

/**
 * In-memory up/down state machine, keyed by any string (e.g. "ego:api" for a
 * probe, "ego:cpu_high" for an alert condition).
 *
 * A key only becomes `down` after `failsBeforeDown` failed results in a row;
 * a single failure is `pending`. `record()` returns the transition it caused
 * — `{ type: "down" }` or `{ type: "recovered", downSince }` — or `null`, so
 * the caller can alert exactly once per outage and once per recovery.
 *
 * The tracker itself lives in memory. To survive a restart, the caller saves
 * `downEntries()` and hands them back to `restore()` at startup: a key that
 * was down then sends its recovery (with the real outage length) instead of
 * nothing, and an outage still going on isn't alerted a second time.
 */
export const createStateTracker = ({ failsBeforeDown = FAILS_BEFORE_DOWN, staleAfterMs = STALE_AFTER_MS } = {}) => {
  const states = new Map();
  // Keys that were down before a restart and haven't been checked since:
  // key → when the outage started (ms, or null if unknown).
  const restored = new Map();

  const record = (key, { up, ms = null, msg = "" }, at = Date.now()) => {
    const current = states.get(key);
    const previous =
      current && !current.error
        ? current
        : restored.has(key)
          ? { fails: failsBeforeDown, down: true, firstFailAt: restored.get(key) }
          : { fails: 0, down: false, firstFailAt: null };
    restored.delete(key);

    if (up) {
      states.set(key, { fails: 0, down: false, firstFailAt: null, ms, msg, checkedAt: at });
      return previous.down ? { type: "recovered", downSince: previous.firstFailAt } : null;
    }

    const fails = previous.fails + 1;
    const firstFailAt = previous.firstFailAt ?? at;
    const becameDown = !previous.down && fails >= failsBeforeDown;

    states.set(key, { fails, down: previous.down || becameDown, firstFailAt, ms, msg, checkedAt: at });
    return becameDown ? { type: "down" } : null;
  };

  /** Stores "state unknown" for a key (e.g. worker not reported) — no transition. */
  const recordError = (key, error, at = Date.now()) => {
    states.set(key, { error, checkedAt: at });
  };

  /** The dashboard view of a key: `null` if never checked. */
  const view = (key, now = Date.now()) => {
    const state = states.get(key);
    if (!state) return null;
    if (state.error) return { error: state.error };

    const stale = now - state.checkedAt > staleAfterMs;
    return {
      up: !state.down,
      ...(!state.down && state.fails > 0 && { pending: true }),
      ms: state.ms,
      msg: state.msg,
      stale,
      ...(stale && { lastCheckedAt: new Date(state.checkedAt).toISOString() }),
      checkedAt: state.checkedAt,
    };
  };

  const isDown = (key) => Boolean(states.get(key)?.down) || restored.has(key);

  /** Every key that is down now: `[{ key, downSince }]`. */
  const downEntries = () => [
    ...[...states]
      .filter(([, state]) => state.down)
      .map(([key, state]) => ({ key, downSince: state.firstFailAt })),
    ...[...restored].map(([key, downSince]) => ({ key, downSince })),
  ];

  /** Marks keys as down from before a restart (see `downEntries()`). */
  const restore = (entries) => {
    for (const { key, downSince = null } of entries) {
      if (!states.has(key)) restored.set(key, downSince);
    }
  };

  const clear = () => {
    states.clear();
    restored.clear();
  };

  return { record, recordError, view, isDown, downEntries, restore, clear };
};
