import { statfs } from "node:fs/promises";
import mongoose from "mongoose";

const DB_CONNECTED = 1;
const GIB = 1024 ** 3;

const round1 = (value) => Math.round(value * 10) / 10;

/**
 * Disk usage of the filesystem at `path` (the server's root by default), in
 * the shape the monitoring checker reads from every project's health
 * endpoint (`checks.disk`). `null` when it can't be read, so the field is
 * left out rather than reported as 0%.
 */
export const readDisk = async (path = "/") => {
  try {
    const stats = await statfs(path);
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    if (!total) return null;

    return {
      used_percent: round1(((total - free) / total) * 100),
      free_gb: round1(free / GIB),
      total_gb: round1(total / GIB),
    };
  } catch {
    return null;
  }
};

/**
 * Liveness of this backend itself: the process answers, MongoDB is
 * connected, plus the server's disk usage. `database` is kept at the top
 * level for existing callers; `checks` follows the shape the monitoring
 * dashboard reads from every project.
 */
export const getHealth = async () => {
  const database = mongoose.connection.readyState === DB_CONNECTED ? "ok" : "down";
  const disk = await readDisk();

  return {
    status: "ok",
    database,
    checks: { database, ...(disk && { disk }) },
  };
};
