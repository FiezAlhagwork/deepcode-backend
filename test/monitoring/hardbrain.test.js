import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mapServer, getServer, clearHardbrainCache } from "../../src/features/monitoring/monitoring.hardbrain.js";
import { hbBody, jsonResponse, mockFetch, hardbrain } from "./helpers.js";
import { CHECK_INTERVAL_MS, HARDBRAIN_TIMEOUT_MS } from "../../src/features/monitoring/monitoring.config.js";

beforeEach(() => clearHardbrainCache());

test("maps the real sample response (CPU %, RAM in MB)", () => {
  const mapped = mapServer(
    { available: true, power_state: "running", busy: false, operation: null, uptime_seconds: 358352 },
    { cpu_percent: 5.4, memory_used_mb: 4095, memory_total_mb: 6144, disk_used_gb: 8.9, uptime_seconds: 358354 },
  );

  assert.deepEqual(mapped, { status: "running", online: true, cpu: 5.4, ram: 66.7, ramUsedGb: 4, ramTotalGb: 6 });
});

test("rounds CPU and RAM to one decimal", () => {
  const { server, metrics } = hbBody({ cpu: 12.345, usedGb: 4.94, totalGb: 12 });
  const mapped = mapServer(server.data.live, metrics.data.current);
  assert.equal(mapped.cpu, 12.3);
  assert.equal(mapped.ram, 41.2);
  assert.equal(mapped.ramUsedGb, 4.9);
});

test("memory_total_mb = 0 gives ram: null instead of dividing by zero", () => {
  const mapped = mapServer({ power_state: "running" }, { cpu_percent: 50, memory_used_mb: 0, memory_total_mb: 0 });
  assert.equal(mapped.ram, null);
  assert.equal(mapped.ramTotalGb, 0);
});

test("never exposes uptime, disk or network", () => {
  const { server, metrics } = hbBody();
  const mapped = mapServer(server.data.live, metrics.data.current);
  assert.deepEqual(Object.keys(mapped).sort(), ["cpu", "online", "ram", "ramTotalGb", "ramUsedGb", "status"]);
});

test("getServer sends the key as a Bearer token and reads both calls", async (t) => {
  const fetchMock = mockFetch(t, hardbrain());

  const server = await getServer("9");

  assert.equal(server.status, "running");
  assert.equal(server.cpu, 10);
  assert.equal(server.stale, false);
  const urls = fetchMock.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(urls, ["https://hardbrain.test/api/v1/servers/9", "https://hardbrain.test/api/v1/servers/9/metrics"]);
  for (const call of fetchMock.mock.calls) {
    assert.equal(call.arguments[1].headers.Authorization, "Bearer test-hb-key");
  }
});

test("a stopped server is reported without asking for metrics", async (t) => {
  const fetchMock = mockFetch(t, hardbrain({ hbDefault: hbBody({ status: "stopped" }) }));

  const server = await getServer("9");

  assert.equal(server.status, "stopped");
  assert.equal(server.online, false);
  assert.equal(server.cpu, null);
  assert.equal(server.ram, null);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("power_state is normalised so a running server is exactly 'running'", async (t) => {
  mockFetch(t, hardbrain({ hbDefault: hbBody({ status: "Running" }) }));
  const server = await getServer("9");
  assert.equal(server.status, "running");
  assert.equal(server.online, true);
});

test("metrics failing on a running server fails the whole check (no fake 'CPU fine')", async (t) => {
  t.mock.method(console, "error", () => {});
  mockFetch(t, hardbrain({ hbDefault: { ...hbBody(), metricsStatus: 502 } }));
  assert.deepEqual(await getServer("9"), { error: "upstream_unavailable" });
});

test("live state not available, or no usable power_state, is an error", async (t) => {
  t.mock.method(console, "error", () => {});
  const noState = hbBody();
  delete noState.server.data.live.power_state;
  mockFetch(
    t,
    hardbrain({ hb: { 1: hbBody({ available: false }), 2: { server: { data: { id: 2 } }, metrics: null }, 3: noState } }),
  );
  assert.deepEqual(await getServer("1"), { error: "upstream_unavailable" });
  assert.deepEqual(await getServer("2"), { error: "bad_response" });
  assert.deepEqual(await getServer("3"), { error: "bad_response" });
});

test("a running server with a missing CPU or RAM number is an error, not 'fine'", async (t) => {
  t.mock.method(console, "error", () => {});
  const withMetrics = (current) => {
    const body = hbBody();
    body.metrics.data.current = { ...body.metrics.data.current, ...current };
    return body;
  };
  mockFetch(
    t,
    hardbrain({
      hb: {
        1: withMetrics({ cpu_percent: null }),
        2: withMetrics({ memory_used_mb: undefined }),
        3: withMetrics({ memory_total_mb: 0 }),
      },
    }),
  );
  for (const id of ["1", "2", "3"]) {
    assert.deepEqual(await getServer(id), { error: "bad_response" }, `server ${id}`);
  }
});

test("a 401 becomes { error: 'unauthorized' } and the log has no key", async (t) => {
  mockFetch(t, hardbrain({ hb: { 9: { httpStatus: 401 } } }));
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));

  assert.deepEqual(await getServer("9"), { error: "unauthorized" });
  assert.ok(logs.some((line) => line.includes("401")));
  assert.ok(logs.every((line) => !line.includes("test-hb-key")));
});

test("maps 403 / 404 / 502 to their reasons", async (t) => {
  t.mock.method(console, "error", () => {});
  const cases = { 1: [403, "forbidden"], 2: [404, "not_found"], 3: [502, "upstream_unavailable"] };
  mockFetch(t, (url) => jsonResponse({ error: {} }, cases[url.split("/servers/")[1].split("/")[0]][0]));

  for (const [id, [, reason]] of Object.entries(cases)) {
    assert.deepEqual(await getServer(id), { error: reason });
  }
});

test("a failed refresh serves the last good data as stale, with the reason in lastError", async (t) => {
  t.mock.method(console, "error", () => {});
  let clock = 1_000_000;
  t.mock.method(Date, "now", () => clock);
  let httpStatus = null;
  mockFetch(t, (url) => (httpStatus ? jsonResponse({ error: {} }, httpStatus) : hardbrain()(url)));

  const fresh = await getServer("9");
  assert.equal(fresh.stale, false);
  assert.equal("lastError" in fresh, false);

  httpStatus = 403;
  clock += 60_000; // past the 30s cache TTL
  const stale = await getServer("9");
  assert.equal(stale.stale, true);
  assert.equal(stale.status, "running");
  assert.equal(stale.lastError, "forbidden");
  assert.equal(stale.lastSuccessAt, new Date(1_000_000).toISOString());
});

test("missing server id returns not_configured without calling HardBrain", async (t) => {
  const fetchMock = mockFetch(t, hardbrain());
  assert.deepEqual(await getServer(undefined), { error: "not_configured" });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("the budget covers the slowest measured server and ends before the next check", () => {
  assert.ok(HARDBRAIN_TIMEOUT_MS >= 35_000);
  assert.ok(HARDBRAIN_TIMEOUT_MS < CHECK_INTERVAL_MS);
});

test("both calls share one budget; no time left = timeout without calling metrics", async (t) => {
  t.mock.method(console, "error", () => {});
  const realSetTimeout = globalThis.setTimeout;
  const delays = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    delays.push(ms);
    return realSetTimeout(fn, ms);
  });
  let clock = 0;
  t.mock.method(Date, "now", () => clock);
  let serverTakes = HARDBRAIN_TIMEOUT_MS - 5_000;
  const fetchMock = mockFetch(t, (url) => {
    if (!url.endsWith("/metrics")) clock += serverTakes;
    return hardbrain()(url);
  });

  assert.equal((await getServer("9")).status, "running");
  assert.deepEqual(delays.slice(0, 2), [HARDBRAIN_TIMEOUT_MS, 5_000]);

  clearHardbrainCache();
  fetchMock.mock.resetCalls();
  serverTakes = HARDBRAIN_TIMEOUT_MS + 1_000;
  assert.deepEqual(await getServer("9"), { error: "timeout" });
  assert.equal(fetchMock.mock.callCount(), 1);
});
