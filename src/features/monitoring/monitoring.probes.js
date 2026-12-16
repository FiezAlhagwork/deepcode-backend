import net from "node:net";
import { performance } from "node:perf_hooks";
import { FETCH_TIMEOUT_MS } from "./monitoring.config.js";
import { timedFetch } from "./monitoring.fetch.js";

// Identifies our checks in the monitored sites' access logs.
const PROBE_HEADERS = { "User-Agent": "DeepCode-Monitor/1.0", Accept: "*/*" };

const elapsedMs = (start) => Math.round(performance.now() - start);

/**
 * Reads a health-endpoint body. Accepts both shapes in use:
 *   Wafacard: { status: "ok", checks: { queue: "ok", ... } }
 *   Ego:      { data: { status: "ok", checks: { queue: "ok" } } }
 * `queue` / `disk` are `undefined` when the endpoint doesn't report them.
 */
export const parseHealthBody = (body) => {
  const root = body?.data && typeof body.data === "object" ? body.data : body;
  return {
    status: root?.status ?? body?.status,
    queue: root?.checks?.queue ?? body?.checks?.queue,
    disk: root?.checks?.disk ?? body?.checks?.disk,
  };
};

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
 * api: up = HTTP 200 + `status: "ok"`.
 * worker: from the same body's `checks.queue` ("ok" = up).
 * disk: from the same body's `checks.disk` (a reading, not up/down).
 * worker/disk are `{ error }` when they can't be known: `not_reported` (the
 * field isn't there yet) or `api_unreachable` (no usable response to read).
 */
export const probeHealth = async (url) => {
  const start = performance.now();
  try {
    const { status, body } = await timedFetch(url, { headers: { ...PROBE_HEADERS, Accept: "application/json" } }, async (response) => ({
      status: response.status,
      body: await response.json().catch(() => null),
    }));
    const ms = elapsedMs(start);

    if (status !== 200 || !body) {
      return {
        api: { up: false, ms, msg: status !== 200 ? `HTTP ${status}` : "invalid_json" },
        worker: { error: "api_unreachable" },
        disk: { error: "api_unreachable" },
      };
    }

    const health = parseHealthBody(body);
    const apiUp = health.status === "ok";
    const worker =
      health.queue === undefined
        ? { error: "not_reported" }
        : { up: health.queue === "ok", ms: null, msg: health.queue === "ok" ? "" : `queue: ${health.queue}` };

    return {
      api: { up: apiUp, ms, msg: apiUp ? "" : `status: ${health.status ?? "missing"}` },
      worker,
      disk: readDisk(health.disk) ?? { error: "not_reported" },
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
