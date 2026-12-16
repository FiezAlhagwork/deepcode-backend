import { test } from "node:test";
import assert from "node:assert/strict";
import { getHealth, readDisk } from "../../src/features/health/health.service.js";
import { parseHealthBody, readDisk as readDiskForMonitoring } from "../../src/features/monitoring/monitoring.probes.js";

test("readDisk reports the root filesystem in GiB and %", async () => {
  const disk = await readDisk();
  assert.ok(disk, "statfs should work on the test machine");
  assert.ok(disk.used_percent >= 0 && disk.used_percent <= 100);
  assert.ok(disk.total_gb > 0);
  assert.ok(disk.free_gb >= 0 && disk.free_gb <= disk.total_gb);
});

test("readDisk returns null when the path can't be read", async () => {
  assert.equal(await readDisk("/definitely/not/a/real/path"), null);
});

test("getHealth has the shape the monitoring checker reads", async () => {
  // No database connection in tests, so `database` is "down".
  const health = await getHealth();
  assert.equal(health.status, "ok");
  assert.equal(health.database, "down");
  assert.equal(health.checks.database, "down");

  // Wrapped in `data` by sendSuccess, exactly like the real response.
  const parsed = parseHealthBody({ success: true, data: health });
  assert.equal(parsed.status, "ok");
  assert.ok(readDiskForMonitoring(parsed.disk), "the checker must be able to read checks.disk");
});
