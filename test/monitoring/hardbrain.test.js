import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  mapServerStatus,
  getServer,
  clearHardbrainCache,
} from "../../src/features/monitoring/monitoring.hardbrain.js";
import { hbBody, jsonResponse, mockFetch, hardbrain } from "./helpers.js";

beforeEach(() => clearHardbrainCache());

test("maps the documented sample response (CPU/RAM math)", () => {
  const mapped = mapServerStatus({
    status: "running",
    online: true,
    cpu_usage: 0.00537658360084691,
    memory_usage: 1228414976,
    memory_total: 12884901888,
    disk_usage: 0,
    disk_total: 107374182400,
    network_in: 0,
    network_out: 0,
    uptime: 5208,
  });

  assert.deepEqual(mapped, {
    status: "running",
    online: true,
    cpu: 0.5,
    ram: 9.5,
    ramUsedGb: 1.1,
    ramTotalGb: 12,
  });
});

test("rounds CPU and RAM to one decimal", () => {
  const mapped = mapServerStatus(hbBody({ cpu: 0.12345, usedGb: 4.94, totalGb: 12 }).data);
  assert.equal(mapped.cpu, 12.3);
  assert.equal(mapped.ram, 41.2);
  assert.equal(mapped.ramUsedGb, 4.9);
});

test("memory_total = 0 gives ram: null instead of dividing by zero", () => {
  const mapped = mapServerStatus({ status: "running", online: 1, cpu_usage: 0.5, memory_usage: 0, memory_total: 0 });
  assert.equal(mapped.ram, null);
  assert.equal(mapped.ramTotalGb, 0);
  assert.equal(mapped.online, true);
});

test("never exposes uptime, disk_* or network_*", () => {
  const mapped = mapServerStatus(hbBody().data);
  for (const key of ["uptime", "disk_usage", "disk_total", "network_in", "network_out"]) {
    assert.equal(key in mapped, false, `${key} must not be returned`);
  }
});

test("getServer sends the read-only key headers and returns fresh data", async (t) => {
  const fetchMock = mockFetch(t, hardbrain());

  const server = await getServer("svc-ego");

  assert.equal(server.status, "running");
  assert.equal(server.stale, false);
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "https://hardbrain.test/reseller/v1/servers/svc-ego/status");
  assert.equal(init.headers["X-API-Key"], "test-hb-key");
  assert.equal(init.headers["X-API-Secret"], "test-hb-secret");
});

test("a 401 becomes { error: 'unauthorized' } and the log has no credentials", async (t) => {
  mockFetch(t, hardbrain({ hb: { "svc-ego": { httpStatus: 401 } } }));
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));

  const server = await getServer("svc-ego");

  assert.deepEqual(server, { error: "unauthorized" });
  assert.ok(logs.some((line) => line.includes("401")));
  for (const line of logs) {
    assert.ok(!line.includes("test-hb-key") && !line.includes("test-hb-secret"));
  }
});

test("maps 403 / 404 / 502 to their reasons", async (t) => {
  t.mock.method(console, "error", () => {});
  const cases = { "svc-a": [403, "forbidden"], "svc-b": [404, "not_found"], "svc-c": [502, "upstream_unavailable"] };
  mockFetch(t, (url) => {
    const svc = url.split("/servers/")[1].split("/")[0];
    return jsonResponse({ success: false }, cases[svc][0]);
  });

  for (const [svc, [, reason]] of Object.entries(cases)) {
    assert.deepEqual(await getServer(svc), { error: reason });
  }
});

test("a failed refresh serves the last good data as stale, with the reason in lastError", async (t) => {
  t.mock.method(console, "error", () => {});
  let clock = 1_000_000;
  t.mock.method(Date, "now", () => clock);
  let httpStatus = null;
  mockFetch(t, (url) => (httpStatus ? jsonResponse({ success: false }, httpStatus) : hardbrain()(url)));

  const fresh = await getServer("svc-ego");
  assert.equal(fresh.stale, false);
  assert.equal("lastError" in fresh, false);

  httpStatus = 403;
  clock += 60_000; // past the 30s cache TTL
  const stale = await getServer("svc-ego");
  assert.equal(stale.stale, true);
  assert.equal(stale.status, "running");
  assert.equal(stale.lastError, "forbidden");
  assert.equal(stale.lastSuccessAt, new Date(1_000_000).toISOString());
});

test("missing svcId returns not_configured without calling HardBrain", async (t) => {
  const fetchMock = mockFetch(t, hardbrain());
  assert.deepEqual(await getServer(undefined), { error: "not_configured" });
  assert.equal(fetchMock.mock.callCount(), 0);
});
