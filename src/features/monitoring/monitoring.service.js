import { HEALTH_WARN_PERCENT, PROJECTS } from "./monitoring.config.js";
import { getServer } from "./monitoring.hardbrain.js";
import { getUptime24h } from "./monitoring.history.js";
import { checker } from "./monitoring.checker.js";

// A part that has real data and says "down" (i.e. failed FAILS_BEFORE_DOWN
// checks in a row — a single failure is `pending`, which still counts as up).
const isDown = (part) => Boolean(part) && !part.error && part.up === false;

// A part we couldn't verify (error) or that shows old data (stale).
// Unknown ≠ down, so these are yellow, never red.
const needsAttention = (part) => Boolean(part) && Boolean(part.error || part.stale);

/**
 * red    — server not running, or server ping / api / web down
 * yellow — worker down, CPU or RAM above 80%, or any part stale/error
 * green  — otherwise
 * Red checks only use parts that actually have data.
 */
export const computeHealth = ({ server, serverPing, api, worker, web }) => {
  const serverHasData = Boolean(server) && !server.error;

  if (
    (serverHasData && server.status !== "running") ||
    isDown(serverPing) ||
    isDown(api) ||
    isDown(web)
  ) {
    return "red";
  }

  if (
    isDown(worker) ||
    (serverHasData && (server.cpu > HEALTH_WARN_PERCENT || server.ram > HEALTH_WARN_PERCENT)) ||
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
 * server CPU/RAM/state from HardBrain (cached 30s). Each part independently
 * resolves to data or `{ error }`, so one failing source never breaks the
 * response.
 */
export const getOverview = async () => {
  const [uptime, ...servers] = await Promise.all([
    getUptime24h(),
    ...PROJECTS.map((project) => getServer(project.svcId)),
  ]);

  return PROJECTS.map((project, index) => {
    // fetchedAt and lastError are internal (timestamp math / alert text) — not part of the response.
    const { fetchedAt: serverFetchedAt, lastError: _lastError, ...server } = servers[index];
    const checkTimes = [];

    const part = (name, enabled) => {
      if (!enabled) return null;
      const view = checker.view(project.key, name);
      if (!view) return { error: "no_data" };
      if (view.error) return view;

      const { checkedAt, ...rest } = view;
      checkTimes.push(checkedAt);
      return { ...rest, uptime24h: uptime[`${project.key}:${name}`] ?? null };
    };

    const parts = {
      server,
      serverPing: part("serverPing", true),
      api: part("api", Boolean(project.checks.api)),
      worker: part("worker", Boolean(project.checks.api && project.checks.worker)),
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
