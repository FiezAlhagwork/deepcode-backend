import { env } from "../../config/env.js";
import { HARDBRAIN_TIMEOUT_MS, SOURCE_TTL_MS, STALE_AFTER_MS } from "./monitoring.config.js";
import { createTtlCache } from "./monitoring.cache.js";
import { fetchJson, UpstreamError } from "./monitoring.fetch.js";

const MB_PER_GB = 1024;

const round = (value, decimals) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const toNumber = (value) => {
  const number = Number(value);
  return value != null && Number.isFinite(number) ? number : null;
};

/**
 * Maps HardBrain's `GET /servers/{id}` `data.live` and
 * `GET /servers/{id}/metrics` `data.current` to the dashboard's server shape.
 * `metrics` is null for a server that isn't running (not fetched). Leaves out
 * uptime (VM boot time, NOT project uptime — must never be shown), disk and
 * network.
 */
export const mapServer = (live, metrics = null) => {
  const status = typeof live?.power_state === "string" ? live.power_state.toLowerCase() : null;
  const cpu = toNumber(metrics?.cpu_percent);
  const usedMb = toNumber(metrics?.memory_used_mb) ?? 0;
  const totalMb = toNumber(metrics?.memory_total_mb) ?? 0;

  return {
    status,
    online: status === "running",
    cpu: cpu != null ? round(cpu, 1) : null,
    ram: totalMb > 0 ? round((usedMb / totalMb) * 100, 1) : null,
    ramUsedGb: round(usedMb / MB_PER_GB, 1),
    ramTotalGb: round(totalMb / MB_PER_GB, 1),
  };
};

const cache = createTtlCache({ ttlMs: SOURCE_TTL_MS });

const fetchServer = async (serverId) => {
  const { hbApi, hbKey } = env.monitoring;
  const headers = { Authorization: `Bearer ${hbKey}`, Accept: "application/json" };
  const base = `${hbApi}/servers/${encodeURIComponent(serverId)}`;
  // Both calls share one deadline, so a slow HardBrain can't hold up the
  // check (and its website/API alerts) for longer than HARDBRAIN_TIMEOUT_MS.
  const deadline = Date.now() + HARDBRAIN_TIMEOUT_MS;
  const get = (url) => {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new UpstreamError("timeout");
    return fetchJson(url, { headers, timeoutMs });
  };

  try {
    const server = await get(base);
    const live = server?.data?.live;
    // HardBrain couldn't read the server's live state right now.
    if (live?.available === false) throw new UpstreamError("upstream_unavailable");
    // No usable state would read as "not running" and send a false alert.
    if (typeof live?.power_state !== "string" || !live.power_state) throw new UpstreamError("bad_response");

    // CPU/RAM only for a running server. A failed call or a missing number
    // fails the whole check: `cpu: null` would read as "CPU fine" and clear a
    // CPU/RAM alert that may still be true.
    let metrics = null;
    if (live.power_state.toLowerCase() === "running") {
      const body = await get(`${base}/metrics`);
      metrics = body?.data?.current;
      const complete =
        toNumber(metrics?.cpu_percent) != null &&
        toNumber(metrics?.memory_used_mb) != null &&
        toNumber(metrics?.memory_total_mb) > 0;
      if (!complete) throw new UpstreamError("bad_response");
    }

    return mapServer(live, metrics);
  } catch (error) {
    // Status code + reason only — never the key or request headers.
    console.error(
      `HardBrain status check failed for server ${serverId}: ${error.reason ?? "unknown"}` +
        (error.status ? ` (HTTP ${error.status})` : ""),
    );
    throw error;
  }
};

/**
 * Cached (30s) state of one HardBrain server (`serverId` = the numeric id
 * from `GET /servers`). Never throws: resolves to the mapped server plus
 * `stale` (and, when stale, `lastSuccessAt` and the internal `lastError`
 * reason, used for alert text only), or to `{ error }` when there's no good
 * value to fall back to.
 */
const toServerView = (result) => {
  if (!result.value) return { error: result.error };

  return {
    ...result.value,
    stale: result.stale,
    ...(result.stale && {
      lastSuccessAt: new Date(result.lastSuccessAt).toISOString(),
      lastError: result.error,
    }),
    fetchedAt: result.fetchedAt,
  };
};

export const getServer = async (serverId) => {
  if (!serverId || !env.monitoring.hbKey) return { error: "not_configured" };
  return toServerView(await cache.get(serverId, () => fetchServer(serverId)));
};

/**
 * For the dashboard: the checker's latest HardBrain result, without asking
 * HardBrain again (some servers take ~10s to answer, and the page would wait
 * for it). Fetches only when there's no recent result, e.g. with the checker
 * off.
 */
export const getLatestServer = async (serverId) => {
  if (!serverId || !env.monitoring.hbKey) return { error: "not_configured" };
  const cached = cache.peek(serverId, STALE_AFTER_MS);
  return cached ? toServerView(cached) : getServer(serverId);
};

export const clearHardbrainCache = () => cache.clear();
