import { env } from "../../config/env.js";
import {
  CHECK_INTERVAL_MS,
  DISK_CRITICAL_PERCENT,
  DISK_WARN_PERCENT,
  PROJECTS,
  STALE_AFTER_MS,
} from "./monitoring.config.js";
import { probeHealth, probeTcp, probeWebsite } from "./monitoring.probes.js";
import { getServer } from "./monitoring.hardbrain.js";
import { recordChecks } from "./monitoring.history.js";
import { createStateTracker } from "./monitoring.state.js";
import { formatConditionAlert, formatPartAlert, sendTelegram } from "./monitoring.alerts.js";

/**
 * The background checker. Once per CHECK_INTERVAL_MS it probes every
 * project's website / API (+ worker and disk via the API's health body) /
 * server port, fetches HardBrain CPU/RAM/state, updates the in-memory state the
 * overview reads, saves the probe results (24h uptime), and sends a Telegram
 * alert for every down/recovered transition.
 *
 * Dependencies are injectable for tests; the app uses the `checker`
 * singleton below.
 */
export const createChecker = ({
  projects = PROJECTS,
  probes = { probeWebsite, probeHealth, probeTcp },
  fetchServer = getServer,
  saveResults = recordChecks,
  notify = sendTelegram,
  now = Date.now,
} = {}) => {
  // Probe parts ("ego:api") and server conditions ("ego:cpu_high") share the
  // same down-after-N-fails state machine, kept in two separate trackers.
  const parts = createStateTracker();
  const conditions = createStateTracker();
  // Latest disk reading per project ("ego:disk") — a gauge, not up/down.
  const readings = new Map();
  let running = false;
  let timer = null;

  const checkProject = async (project, alerts, history) => {
    const { web, api, worker, disk, ping } = project.checks;
    const pingHost = ping === undefined ? new URL(web).hostname : ping;
    const [webResult, healthResult, pingResult, server] = await Promise.all([
      probes.probeWebsite(web),
      api ? probes.probeHealth(api) : null,
      pingHost ? probes.probeTcp(pingHost, 443) : null,
      fetchServer(project.svcId),
    ]);
    const at = now();

    // Returns the transition it caused (or null). `coveredBy` is the
    // transition of another part with the same cause: no second alert for it.
    const recordPart = (part, result, coveredBy = null) => {
      const key = `${project.key}:${part}`;
      if (result.error) {
        parts.recordError(key, result.error, at);
        return null;
      }
      const transition = parts.record(key, result, at);
      history.push({ project: project.key, part, up: result.up, ms: result.ms, checkedAt: new Date(at) });
      if (transition && transition.type !== coveredBy?.type) {
        alerts.push(formatPartAlert(project, part, transition, result, at));
      }
      return transition;
    };

    recordPart("web", webResult);
    if (pingResult) recordPart("serverPing", pingResult);
    if (healthResult) {
      // A dead worker makes the health endpoint itself fail (503), and the API
      // alert already names the queue.
      const apiTransition = recordPart("api", healthResult.api);
      if (worker) recordPart("worker", healthResult.worker, apiTransition);
    }

    const recordCondition = (condition, isProblem) => {
      const transition = conditions.record(`${project.key}:${condition}`, { up: !isProblem }, at);
      if (transition) alerts.push(formatConditionAlert(project, condition, transition, server));
    };

    // Two levels, one message: when both change in the same check, only the
    // urgent one is sent on the way up and only the warning on the way down.
    const recordDisk = (reading) => {
      const record = (condition, limit) =>
        conditions.record(`${project.key}:${condition}`, { up: reading.usedPercent < limit }, at);
      const high = record("disk_high", DISK_WARN_PERCENT);
      const critical = record("disk_critical", DISK_CRITICAL_PERCENT);

      const useCritical = critical && !(high && critical.type === "recovered");
      const transition = useCritical ? critical : high;
      if (transition) {
        alerts.push(formatConditionAlert(project, useCritical ? "disk_critical" : "disk_high", transition, reading));
      }
    };

    if (healthResult && disk) {
      const reading = healthResult.disk;
      readings.set(`${project.key}:disk`, { ...reading, checkedAt: at });
      // No reading (not reported / API down) leaves the disk alerts as they were.
      if (!reading.error) recordDisk(reading);
    }

    // Only alert on HardBrain problems that are actual failures — a missing
    // key/svcId is a config gap, already warned about at startup.
    const fresh = !server.error && !server.stale;
    if (server.error !== "not_configured") recordCondition("hardbrain_unreachable", !fresh);
    if (fresh) {
      recordCondition("not_running", server.status !== "running");
      recordCondition("cpu_high", server.cpu != null && server.cpu > env.monitoring.cpuLimit);
      recordCondition("ram_high", server.ram != null && server.ram > env.monitoring.ramLimit);
    }
  };

  /** Runs every check once. Skips if the previous run is still in progress. */
  const runOnce = async () => {
    if (running) return;
    running = true;

    try {
      const alerts = [];
      const history = [];

      await Promise.all(
        projects.map((project) =>
          checkProject(project, alerts, history).catch((error) => {
            console.error(`Monitoring check failed for ${project.key}:`, error.message);
          }),
        ),
      );

      try {
        await saveResults(history);
      } catch (error) {
        console.error("Monitoring: saving check results failed:", error.message);
      }

      for (const text of alerts) await notify(text);
    } finally {
      running = false;
    }
  };

  const start = () => {
    if (timer) return;
    runOnce();
    timer = setInterval(runOnce, CHECK_INTERVAL_MS);
  };

  const stop = () => {
    clearInterval(timer);
    timer = null;
  };

  /** Latest disk reading: `null` if never read, `{ error }`, or the reading (+ `stale`). */
  const viewDisk = (key, at) => {
    const reading = readings.get(key);
    if (!reading) return null;
    if (reading.error) return { error: reading.error };

    const { checkedAt, ...value } = reading;
    const stale = at - checkedAt > STALE_AFTER_MS;
    return { ...value, stale, ...(stale && { lastCheckedAt: new Date(checkedAt).toISOString() }), checkedAt };
  };

  /** Dashboard view of one part ("ego", "api") — `null` if never checked. */
  const view = (projectKey, part) =>
    part === "disk" ? viewDisk(`${projectKey}:disk`, now()) : parts.view(`${projectKey}:${part}`, now());

  return { runOnce, start, stop, view };
};

export const checker = createChecker();

/**
 * Starts the background checker, unless disabled (MONITORING_ENABLED=false)
 * or this is not the first instance of a pm2 cluster — every instance would
 * otherwise probe the sites and send every Telegram alert once per instance.
 */
export const startMonitoring = () => {
  if (!env.monitoring.enabled) {
    console.log("Monitoring checker disabled (MONITORING_ENABLED=false).");
    return;
  }

  const instance = process.env.NODE_APP_INSTANCE;
  if (instance !== undefined && instance !== "0") {
    console.log(`Monitoring checker skipped on pm2 instance ${instance} (runs on instance 0 only).`);
    return;
  }

  checker.start();
  console.log(`🩺 Monitoring checker started (every ${CHECK_INTERVAL_MS / 1000}s).`);
};

export const stopMonitoring = () => checker.stop();
