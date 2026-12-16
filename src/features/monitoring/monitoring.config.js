import { env } from "../../config/env.js";

/**
 * The monitored projects, in the order GET /api/monitoring/overview returns
 * them. This is the ONE place to add a project or change what is checked.
 *
 * - `svcId`: HardBrain service id (from env) → server state / CPU / RAM.
 * - `checks.web`: public site URL. Redirects are followed; up = final HTTP
 *   status < 400.
 * - `checks.api`: health-endpoint URL, or `null` for website-only projects.
 *   Up = HTTP 200 with `status: "ok"` (top-level or under `data`).
 * - `checks.worker`: `true` to read the queue worker's state from that same
 *   health response (`checks.queue`), `false` to not monitor a worker.
 * - The server ping is a TCP connect to the web URL's host on port 443.
 *
 * To add a project: add an entry here plus its `HB_SVC_*` var in
 * config/env.js and .env.example.
 */
export const PROJECTS = [
  {
    key: "ego",
    name: "Ego Delivery",
    svcId: env.monitoring.svc.ego,
    checks: {
      web: "https://egodelivery.com",
      api: "https://egodelivery.com/api/v1/health",
      worker: true,
    },
  },
  {
    key: "aldek",
    name: "Aldek",
    svcId: env.monitoring.svc.aldek,
    checks: { web: "https://aldek-trading-company.com/en/", api: null, worker: false },
  },
  {
    key: "karim",
    name: "Karim Travel",
    svcId: env.monitoring.svc.karim,
    checks: { web: "https://karim-tourism.com/en", api: null, worker: false },
  },
  {
    key: "wafacard",
    name: "Wafacard",
    svcId: env.monitoring.svc.wafacard,
    checks: {
      web: "https://wafacard.app/",
      api: "https://api.wafacard.app/api/v1/health",
      worker: true,
    },
  },
];

// How often the background checker runs every check.
export const CHECK_INTERVAL_MS = 60_000;
// Per-request timeout for every probe/upstream call.
export const FETCH_TIMEOUT_MS = 8_000;
// HardBrain results are cached this long (shared by the checker and the overview).
export const SOURCE_TTL_MS = 30_000;
// A part is only "down" (red, alert sent) after this many failed checks in a
// row; a single failure shows as `pending` — avoids alerts on one-off blips.
export const FAILS_BEFORE_DOWN = 2;
// A part whose last check is older than this is reported as `stale`
// (the checker stopped or is stuck).
export const STALE_AFTER_MS = 3 * CHECK_INTERVAL_MS;
// Check results are kept this long (MongoDB TTL index), enough for 24h uptime.
export const HISTORY_RETENTION_SECONDS = 48 * 60 * 60;
// The 24h-uptime aggregation is cached this long.
export const UPTIME_CACHE_TTL_MS = 60_000;

// Overview `health` turns yellow above this CPU/RAM %. Separate from
// CPU_LIMIT/RAM_LIMIT, which trigger Telegram alerts.
export const HEALTH_WARN_PERCENT = 80;
