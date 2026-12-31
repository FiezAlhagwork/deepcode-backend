import { DISK_CRITICAL_PERCENT, DISK_WARN_PERCENT, HEALTH_WARN_PERCENT, PROJECTS } from "./monitoring.config.js";
import { getLatestServer } from "./monitoring.hardbrain.js";
import { getUptime24h } from "./monitoring.history.js";
import { checker } from "./monitoring.checker.js";

// A part that has real data and says "down" (i.e. failed FAILS_BEFORE_DOWN
// checks in a row — a single failure is `pending`, which still counts as up).
const isDown = (part) => Boolean(part) && !part.error && part.up === false;

// A part we couldn't verify (error) or that shows old data (stale).
// Unknown ≠ down, so these are yellow, never red.
const needsAttention = (part) => Boolean(part) && Boolean(part.error || part.stale);

const diskUsed = (disk) => (disk && !disk.error ? disk.usedPercent : null);

// Projects leave `checks.disk` out when they can't read the disk; agreed with
// their developers that this is "no data", not a problem.
const diskNeedsAttention = (disk) => needsAttention(disk) && disk.error !== "not_reported";

/**
 * red    — server not running, server ping / api / web down, or disk at 90%+
 * yellow — worker down, CPU or RAM above 80%, disk at 80%+, or any part
 *          stale/error (except a disk that just isn't reported)
 * green  — otherwise
 * Red checks only use parts that actually have data.
 */
export const computeHealth = ({ server, serverPing, api, worker, disk, web }) => {
  const serverHasData = Boolean(server) && !server.error;

  if (
    (serverHasData && server.status !== "running") ||
    isDown(serverPing) ||
    isDown(api) ||
    isDown(web) ||
    diskUsed(disk) >= DISK_CRITICAL_PERCENT
  ) {
    return "red";
  }

  if (
    isDown(worker) ||
    (serverHasData && (server.cpu > HEALTH_WARN_PERCENT || server.ram > HEALTH_WARN_PERCENT)) ||
    diskUsed(disk) >= DISK_WARN_PERCENT ||
    diskNeedsAttention(disk) ||
    [server, serverPing, api, worker, web].some(needsAttention)
  ) {
    return "yellow";
  }

  return "green";
};

const oldestIso = (...timestamps) => {
  const known = timestamps.filter((ts) => typeof ts === "number");
  return known.length ? new Date(Math.min(...known)).toISOString() : null;
};

/**
 * One entry per configured project, in config order. Probe parts come from
 * the background checker's in-memory state (+ 24h uptime from MongoDB);
 * server CPU/RAM/state from the checker's latest HardBrain result. Each part independently
 * resolves to data or `{ error }`, so one failing source never breaks the
 * response.
 */
export const getOverview = async () => {
  const [uptime, ...servers] = await Promise.all([
    getUptime24h(),
    ...PROJECTS.map((project) => getLatestServer(project.svcId)),
  ]);

  return PROJECTS.map((project, index) => {
    // fetchedAt and lastError are internal (timestamp math / alert text) — not part of the response.
    const { fetchedAt: serverFetchedAt, lastError: _lastError, ...server } = servers[index];
    const checkTimes = [];

    const { checks } = project;
    const part = (name, enabled, { withUptime = true } = {}) => {
      if (!enabled) return null;
      const view = checker.view(project.key, name);
      if (!view) return { error: "no_data" };
      if (view.error) return view;

      const { checkedAt, ...rest } = view;
      checkTimes.push(checkedAt);
      return withUptime ? { ...rest, uptime24h: uptime[`${project.key}:${name}`] ?? null } : rest;
    };

    const parts = {
      server,
      serverPing: part("serverPing", checks.ping !== null),
      api: part("api", Boolean(checks.api)),
      worker: part("worker", Boolean(checks.api && checks.worker)),
      // A reading, not up/down: no uptime24h.
      disk: part("disk", Boolean(checks.api && checks.disk), { withUptime: false }),
      web: part("web", true),
    };

    return {
      key: project.key,
      name: project.name,
      health: computeHealth(parts),
      ...parts,
      updatedAt: oldestIso(serverFetchedAt, ...checkTimes),
    };
  });
};
