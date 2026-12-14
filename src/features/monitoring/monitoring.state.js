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
 * Not persisted: after a restart, an ongoing outage is detected (and alerted)
 * again after `failsBeforeDown` checks.
 */
export const createStateTracker = ({ failsBeforeDown = FAILS_BEFORE_DOWN, staleAfterMs = STALE_AFTER_MS } = {}) => {
  const states = new Map();

  const record = (key, { up, ms = null, msg = "" }, at = Date.now()) => {
    const previous = states.get(key) ?? { fails: 0, down: false, firstFailAt: null };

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

  const isDown = (key) => Boolean(states.get(key)?.down);

  const clear = () => states.clear();

  return { record, recordError, view, isDown, clear };
};
