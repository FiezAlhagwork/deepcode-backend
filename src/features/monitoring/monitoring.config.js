import { env } from "../../config/env.js";

/**
 * The monitored projects, in the order GET /api/monitoring/overview returns
 * them. This is the ONE place to add a project or change what is checked.
 *
 * - `svcId`: HardBrain service id (from env) → server state / CPU / RAM.
 * - `checks.web`: public site URL. Redirects are followed; up = final HTTP
 *   status < 400.
 * - `checks.api`: health-endpoint URL, or `null` for website-only projects.
 *   Up = HTTP 200 with `status: "ok"` (top-level or under `data`) within
 *   HEALTH_TIMEOUT_MS.
 * - `checks.worker`: `true` to read the queue worker's state from that same
 *   health response (`checks.queue`), `false` to not monitor a worker.
 * - `checks.disk`: `true` to read the server's disk usage from that same
 *   health response (`checks.disk.used_percent`), `false` to not show it.
 * - `checks.ping`: host for the server ping (a TCP connect on port 443).
 *   Leave it out to ping the web URL's host. Set it to the server's real IP
 *   when the site is behind a proxy/CDN such as Cloudflare (the domain would
 *   answer even with the server down), or `null` for no ping at all.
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
      disk: true,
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
    name: "Wafa",
    svcId: env.monitoring.svc.wafacard,
    checks: {
      web: "https://wafacard.app/",
      api: "https://api.wafacard.app/api/v1/health",
      worker: true,
      disk: true,
    },
  },
  {
    // No queue worker, so its health endpoint doesn't report `queue`.
    key: "durjewels",
    name: "Dur Jewels",
    svcId: env.monitoring.svc.durjewels,
    checks: {
      web: "https://durjewels.com",
      api: "https://api.durjewels.com/api/v1/health",
      worker: false,
      disk: true,
    },
  },
  {
    // Behind Cloudflare: pinging the domain would reach Cloudflare and stay
    // "up" with the server down, so the ping goes to the server's real IP.
    key: "jeeda",
    name: "Jeeda",
    svcId: env.monitoring.svc.jeeda,
    checks: { web: "https://jeeda.design/", api: null, worker: false, ping: "38.97.56.159" },
  },
  {
    // Our own server: this backend and the company website run on it. The
    // checker runs here too, so it can't report this server going down (or
    // ping it meaningfully) — an external uptime service on GET /api/health
    // covers that. The card adds HardBrain CPU/RAM, the website, this
    // backend's own public health endpoint (MongoDB) and the disk.
    key: "deepcode",
    name: "DeepCode",
    svcId: env.monitoring.svc.deepcode,
    checks: {
      web: "https://deepcodesolution.com",
      api: "https://deepcodesolution.com/api/health",
      worker: false,
      disk: true,
      ping: null,
    },
  },
  {
    // The company mail server (MX for deepcodesolution.com). No API: the card
    // shows HardBrain CPU/RAM, the webmail page and the server ping (its
    // domain points straight at the server, not through Cloudflare).
    key: "deepcodemail",
    name: "DeepCode Mail",
    svcId: env.monitoring.svc.deepcodemail,
    checks: { web: "https://mail.deepcodesolution.com/webmail/", api: null, worker: false },
  },
  {
    // Its health endpoint is Ego-style (status under `data`), with each
    // service as an object: `checks.queue` is { status: "ok", ... }.
    key: "smartlife",
    name: "Smart Life",
    svcId: env.monitoring.svc.smartlife,
    checks: {
      web: "https://smartlife.sy",
      api: "https://api.smartlife.sy/api/v1/health",
      worker: true,
      disk: true,
    },
  },
];

// How often the background checker runs every check.
export const CHECK_INTERVAL_MS = 60_000;
// Per-request timeout for every probe/upstream call.
export const FETCH_TIMEOUT_MS = 8_000;
// Health endpoints get longer: agreed with the projects' backend developers
// ("no answer within 10 seconds = down").
export const HEALTH_TIMEOUT_MS = 10_000;
// HardBrain gets one budget per server for both of its calls (state, then
// metrics). Measured 2026-12-31: some servers take ~10s per call even alone;
// with all 9 asked at once the slowest needed ~31s for both calls (~17s + ~13s),
// so 25s gave constant timeouts. Still under the check interval, so a check
// always ends before the next one starts.
export const HARDBRAIN_TIMEOUT_MS = 40_000;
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
// Disk usage % agreed with the projects' backend developers: from 80 the card
// is yellow and a warning is sent, from 90 it's red and an urgent alert is
// sent. A full disk stops the database and the logs, so it's the one gauge
// that can turn a card red.
export const DISK_WARN_PERCENT = 80;
export const DISK_CRITICAL_PERCENT = 90;
