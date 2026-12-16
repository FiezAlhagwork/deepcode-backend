import { env } from "../../config/env.js";
import { SOURCE_TTL_MS } from "./monitoring.config.js";
import { createTtlCache } from "./monitoring.cache.js";
import { fetchJson, UpstreamError } from "./monitoring.fetch.js";

const BYTES_PER_GB = 1024 ** 3;

const round = (value, decimals) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/**
 * Maps HardBrain's `GET /servers/{svcId}/status` `data` object to the
 * dashboard's server shape. Deliberately drops `uptime` (VM boot time, NOT
 * project uptime — must never be shown), `disk_*` and `network_*`.
 */
export const mapServerStatus = (data) => {
  const memoryUsed = Number(data?.memory_usage) || 0;
  const memoryTotal = Number(data?.memory_total) || 0;
  const cpuUsage = Number(data?.cpu_usage);

  return {
    status: data?.status ?? null,
    online: Boolean(data?.online),
    cpu: Number.isFinite(cpuUsage) ? round(cpuUsage * 100, 1) : null,
    ram: memoryTotal > 0 ? round((memoryUsed / memoryTotal) * 100, 1) : null,
    ramUsedGb: round(memoryUsed / BYTES_PER_GB, 1),
    ramTotalGb: round(memoryTotal / BYTES_PER_GB, 1),
  };
};

const cache = createTtlCache({ ttlMs: SOURCE_TTL_MS });

const fetchServer = async (svcId) => {
  const { hbApi, hbKey, hbSecret } = env.monitoring;

  try {
    const body = await fetchJson(`${hbApi}/servers/${encodeURIComponent(svcId)}/status`, {
      headers: { "X-API-Key": hbKey, "X-API-Secret": hbSecret, Accept: "application/json" },
    });

    if (!body?.success || !body.data) throw new UpstreamError("bad_response");

    return mapServerStatus(body.data);
  } catch (error) {
    // Status code + reason only — never the key/secret or request headers.
    console.error(
      `HardBrain status check failed for svc ${svcId}: ${error.reason ?? "unknown"}` +
        (error.status ? ` (HTTP ${error.status})` : ""),
    );
    throw error;
  }
};

/**
 * Cached (30s) server state for one HardBrain service. Never throws:
 * resolves to the mapped server plus `stale` (and, when stale, `lastSuccessAt`
 * and the internal `lastError` reason, used for alert text only), or to
 * `{ error }` when there's no good value to fall back to.
 */
export const getServer = async (svcId) => {
  const { hbKey, hbSecret } = env.monitoring;
  if (!svcId || !hbKey || !hbSecret) return { error: "not_configured" };

  const result = await cache.get(svcId, () => fetchServer(svcId));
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

export const clearHardbrainCache = () => cache.clear();
