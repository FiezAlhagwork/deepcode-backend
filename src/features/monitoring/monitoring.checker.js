import { env } from "../../config/env.js";
import { CHECK_INTERVAL_MS, PROJECTS } from "./monitoring.config.js";
import { probeHealth, probeTcp, probeWebsite } from "./monitoring.probes.js";
import { getServer } from "./monitoring.hardbrain.js";
import { recordChecks } from "./monitoring.history.js";
import { createStateTracker } from "./monitoring.state.js";
import { formatConditionAlert, formatPartAlert, sendTelegram } from "./monitoring.alerts.js";

/**
 * The background checker. Once per CHECK_INTERVAL_MS it probes every
 * project's website / API (+ worker via the API's health body) / server
 * port, fetches HardBrain CPU/RAM/state, updates the in-memory state the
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
  let running = false;
  let timer = null;

  const checkProject = async (project, alerts, history) => {
    const { web, api, worker } = project.checks;
    const [webResult, healthResult, pingResult, server] = await Promise.all([
      probes.probeWebsite(web),
      api ? probes.probeHealth(api) : null,
      probes.probeTcp(new URL(web).hostname, 443),
      fetchServer(project.svcId),
    ]);
    const at = now();

    const recordPart = (part, result) => {
      const key = `${project.key}:${part}`;
      if (result.error) {
        parts.recordError(key, result.error, at);
        return;
      }
      const transition = parts.record(key, result, at);
      history.push({ project: project.key, part, up: result.up, ms: result.ms, checkedAt: new Date(at) });
      if (transition) alerts.push(formatPartAlert(project, part, transition, result, at));
    };

    recordPart("web", webResult);
    recordPart("serverPing", pingResult);
    if (healthResult) {
      recordPart("api", healthResult.api);
      if (worker) recordPart("worker", healthResult.worker);
    }

    const recordCondition = (condition, isProblem) => {
      const transition = conditions.record(`${project.key}:${condition}`, { up: !isProblem }, at);
      if (transition) alerts.push(formatConditionAlert(project, condition, transition, server));
    };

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

  /** Dashboard view of one part ("ego", "api") — `null` if never checked. */
  const view = (projectKey, part) => parts.view(`${projectKey}:${part}`, now());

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
