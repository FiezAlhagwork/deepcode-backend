import { UPTIME_CACHE_TTL_MS } from "./monitoring.config.js";
import { createTtlCache } from "./monitoring.cache.js";
import { MonitorCheck } from "./monitoring.model.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Saves one checker cycle's results: `[{ project, part, up, ms, checkedAt }]`. */
export const recordChecks = async (results) => {
  if (results.length === 0) return;
  await MonitorCheck.insertMany(results, { ordered: false });
};

/** `[{ _id: { project, part }, total, up }]` → `{ "ego:api": 99.93, ... }` (2 decimals). */
export const toUptimeMap = (groups) => {
  const uptime = {};
  for (const { _id, total, up } of groups) {
    if (total > 0) uptime[`${_id.project}:${_id.part}`] = Math.round((up / total) * 10_000) / 100;
  }
  return uptime;
};

const fetchUptime24h = async () => {
  const groups = await MonitorCheck.aggregate([
    { $match: { checkedAt: { $gte: new Date(Date.now() - DAY_MS) } } },
    {
      $group: {
        _id: { project: "$project", part: "$part" },
        total: { $sum: 1 },
        up: { $sum: { $cond: ["$up", 1, 0] } },
      },
    },
  ]);
  return toUptimeMap(groups);
};

const cache = createTtlCache({ ttlMs: UPTIME_CACHE_TTL_MS });

/**
 * 24h uptime % per "project:part", cached for a minute. Never throws: if the
 * aggregation fails with no previous value, resolves to `{}` (every
 * `uptime24h` then shows as `null`).
 */
export const getUptime24h = async () => {
  const result = await cache.get("uptime24h", fetchUptime24h);
  return result.value ?? {};
};

export const clearUptimeCache = () => cache.clear();
