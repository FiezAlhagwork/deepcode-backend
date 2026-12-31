import net from "node:net";
import { performance } from "node:perf_hooks";
import { FETCH_TIMEOUT_MS, HEALTH_TIMEOUT_MS } from "./monitoring.config.js";
import { timedFetch } from "./monitoring.fetch.js";

// Identifies our checks in the monitored sites' access logs.
const PROBE_HEADERS = { "User-Agent": "DeepCode-Monitor/1.0", Accept: "*/*" };

const elapsedMs = (start) => Math.round(performance.now() - start);

// Longest failure text passed on to Telegram and the dashboard.
const MAX_MESSAGE_LENGTH = 200;

const isObject = (value) => typeof value === "object" && value !== null;

// A service's result as a string: "ok" (Wafa) or { status: "ok", ... } (Smart Life).
const checkStatus = (result) => (isObject(result) ? result.status : result);

/**
 * Reads a health-endpoint body. Accepts every shape in use:
 *   Wafa:             { status, checks: { queue: "ok", disk: {...}, ... } }
 *   Ego, DeepCode:    { data: { status, checks } }
 *   Ego (failing):    { message, code, context: { checks } }
 *   DeepCode (failing): { success: false, error: { message } }
 *   Smart Life:       { data: { status, checks: { queue: { status: "ok", ... }, ... } } }
 * A service's result is either a string ("ok") or an object with `status`;
 * `queue` is that string either way. `queue` / `disk` are `undefined` when the endpoint doesn't report them.
 * `message` is the endpoint's own failure text, `failedChecks` the services
 * it reports as anything but "ok" (e.g. ["queue fail"]).
 */
export const parseHealthBody = (body) => {
  const root = isObject(body?.data) ? body.data : body;
  const checks = [root?.checks, body?.checks, body?.context?.checks].find(isObject) ?? {};
  const message = body?.message ?? body?.error?.message;

  return {
    status: root?.status ?? body?.status,
    queue: checkStatus(checks.queue),
    disk: checks.disk,
    message: typeof message === "string" && message.trim() ? message.trim() : null,
    failedChecks: Object.entries(checks)
      .map(([name, result]) => [name, checkStatus(result)])
      .filter(([, status]) => typeof status === "string" && status !== "ok")
      .map(([name, status]) => `${name} ${status}`),
  };
};

/** Why a health endpoint is failing: its own message, else the failed services, else `fallback`. */
const describeFailure = ({ message, failedChecks }, fallback) =>
  (message ?? (failedChecks.join(", ") || fallback)).slice(0, MAX_MESSAGE_LENGTH);

const toNumber = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * `checks.disk` → `{ usedPercent, freeGb, totalGb }`, or `null` when it's
 * missing or has no valid `used_percent` (0–100). `free_gb` / `total_gb` are
 * optional extras (`null` if absent).
 */
export const readDisk = (disk) => {
  const usedPercent = toNumber(disk?.used_percent);
  if (usedPercent === null || usedPercent < 0 || usedPercent > 100) return null;
  return { usedPercent, freeGb: toNumber(disk.free_gb), totalGb: toNumber(disk.total_gb) };
};

/** Website check: follows redirects; up = final HTTP status < 400. */
export const probeWebsite = async (url) => {
  const start = performance.now();
  try {
    const status = await timedFetch(url, { headers: PROBE_HEADERS, redirect: "follow" }, async (response) => {
      await response.body?.cancel();
      return response.status;
    });
    const up = status < 400;
    return { up, ms: elapsedMs(start), msg: up ? "" : `HTTP ${status}` };
  } catch (error) {
    return { up: false, ms: null, msg: error.reason ?? "network_error" };
  }
};

/**
 * Health-endpoint check → `{ api, worker, disk }`.
 * api: up = HTTP 200 + `status: "ok"`; `msg` says what failed.
 * worker: from the same body's `checks.queue` ("ok" or { status: "ok" } = up).
 * disk: from the same body's `checks.disk` (a reading, not up/down).
 * A failing endpoint (503) still names its services, so worker/disk are read
 * from it too. They are `{ error }` when they can't be known: `not_reported`
 * (a healthy answer without the field) or `api_unreachable` (a failing one).
 */
export const probeHealth = async (url) => {
  const start = performance.now();
  try {
    const { status, body } = await timedFetch(
      url,
      { headers: { ...PROBE_HEADERS, Accept: "application/json" } },
      async (response) => ({ status: response.status, body: await response.json().catch(() => null) }),
      HEALTH_TIMEOUT_MS,
    );
    const ms = elapsedMs(start);
    const health = parseHealthBody(body);
    const answeredOk = status === 200 && isObject(body);
    const apiUp = answeredOk && health.status === "ok";

    let fallback = `status: ${health.status ?? "missing"}`;
    if (status !== 200) fallback = `HTTP ${status}`;
    else if (!isObject(body)) fallback = "invalid_json";

    const unknown = { error: answeredOk ? "not_reported" : "api_unreachable" };
    const workerUp = health.queue === "ok";

    return {
      api: { up: apiUp, ms, msg: apiUp ? "" : describeFailure(health, fallback) },
      worker:
        health.queue === undefined
          ? unknown
          : { up: workerUp, ms: null, msg: workerUp ? "" : `queue: ${health.queue}` },
      disk: readDisk(health.disk) ?? unknown,
    };
  } catch (error) {
    return {
      api: { up: false, ms: null, msg: error.reason ?? "network_error" },
      worker: { error: "api_unreachable" },
      disk: { error: "api_unreachable" },
    };
  }
};

/** Server reachability: TCP connect to host:port (no ICMP — needs no privileges). */
export const probeTcp = (host, port = 443, timeoutMs = FETCH_TIMEOUT_MS) =>
  new Promise((resolve) => {
    const start = performance.now();
    const socket = net.connect({ host, port });

    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish({ up: true, ms: elapsedMs(start), msg: "" }));
    socket.once("timeout", () => finish({ up: false, ms: null, msg: "timeout" }));
    socket.once("error", (error) => finish({ up: false, ms: null, msg: error.code ?? "network_error" }));
  });
