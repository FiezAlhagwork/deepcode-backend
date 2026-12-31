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

const PART_LABELS = { server: "Server", serverPing: "Server ping", api: "API", worker: "Worker", web: "Website", disk: "Disk" };

const errorText = (error) => (error === "no_data" ? "not checked yet" : error.replaceAll("_", " "));

const withMsg = (text, part) => (part.msg ? `${text} (${part.msg})` : text);

/**
 * Why a project isn't green, as short readable reasons, split by colour:
 * red    — server not running, server ping / api / web down, or disk at 90%+
 * yellow — worker down, CPU or RAM above 80%, disk at 80%+, or any part
 *          stale/error (except a disk that just isn't reported)
 * Red checks only use parts that actually have data. `computeHealth` reads
 * its colour from here, so the colour and the reasons can't disagree.
 */
export const healthReasons = ({ server, serverPing, api, worker, disk, web }) => {
  const red = [];
  const yellow = [];
  const serverHasData = Boolean(server) && !server.error;
  const used = diskUsed(disk);

  if (serverHasData && server.status !== "running") red.push(`Server ${server.status ?? "state unknown"}`);
  for (const [name, part] of Object.entries({ serverPing, api, web })) {
    if (isDown(part)) red.push(withMsg(`${PART_LABELS[name]} down`, part));
  }
  if (used >= DISK_CRITICAL_PERCENT) red.push(`Disk ${used}%`);

  if (isDown(worker)) yellow.push(withMsg("Worker down", worker));
  if (serverHasData && server.cpu > HEALTH_WARN_PERCENT) yellow.push(`CPU ${server.cpu}%`);
  if (serverHasData && server.ram > HEALTH_WARN_PERCENT) yellow.push(`RAM ${server.ram}%`);
  if (used >= DISK_WARN_PERCENT && used < DISK_CRITICAL_PERCENT) yellow.push(`Disk ${used}%`);
  const attention = { server, serverPing, api, worker, web, ...(diskNeedsAttention(disk) && { disk }) };
  for (const [name, part] of Object.entries(attention)) {
    if (!needsAttention(part)) continue;
    yellow.push(`${PART_LABELS[name]}: ${part.error ? errorText(part.error) : "stale data"}`);
  }

  return { red, yellow };
};

export const computeHealth = (parts) => {
  const { red, yellow } = healthReasons(parts);
  if (red.length) return "red";
  return yellow.length ? "yellow" : "green";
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
