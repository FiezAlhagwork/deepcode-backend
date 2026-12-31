import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {
  parseHealthBody,
  readDisk,
  probeHealth,
  probeTcp,
  probeWebsite,
} from "../../src/features/monitoring/monitoring.probes.js";
import { jsonResponse, mockFetch } from "./helpers.js";

const noFailure = { message: null, failedChecks: [] };

test("parseHealthBody reads the Wafa (top-level) shape", () => {
  assert.deepEqual(
    parseHealthBody({ status: "ok", checks: { database: "ok", cache: "ok", queue: "ok" } }),
    { status: "ok", queue: "ok", disk: undefined, ...noFailure },
  );
});

test("parseHealthBody reads the Ego (data-wrapped) shape, with and without queue", () => {
  assert.deepEqual(parseHealthBody({ data: { status: "ok", server_time: "x" } }), {
    status: "ok",
    queue: undefined,
    disk: undefined,
    ...noFailure,
  });
  assert.deepEqual(parseHealthBody({ data: { status: "ok", checks: { queue: "down" } } }), {
    status: "ok",
    queue: "down",
    disk: undefined,
    message: null,
    failedChecks: ["queue down"],
  });
});

test("parseHealthBody reads services given as objects (Smart Life)", () => {
  const disk = { used_percent: 10.1, free_gb: 87, total_gb: 96.7 };
  assert.deepEqual(
    parseHealthBody({
      data: {
        status: "ok",
        checks: {
          database: { status: "ok", latency_ms: 4.8 },
          queue: { status: "ok", age_seconds: 8 },
          scheduler: { status: "ok" },
          disk,
        },
      },
    }),
    { status: "ok", queue: "ok", disk, ...noFailure },
  );
  assert.deepEqual(
    parseHealthBody({ data: { status: "fail", checks: { database: { status: "fail" }, queue: { status: "ok" }, disk } } }),
    { status: "fail", queue: "ok", disk, message: null, failedChecks: ["database fail"] },
  );
});

test("readDisk maps checks.disk and rejects missing or invalid values", () => {
  assert.deepEqual(readDisk({ used_percent: 72.4, free_gb: 27.6, total_gb: 100 }), {
    usedPercent: 72.4,
    freeGb: 27.6,
    totalGb: 100,
  });
  assert.deepEqual(readDisk({ used_percent: 50 }), { usedPercent: 50, freeGb: null, totalGb: null });
  for (const invalid of [undefined, null, "ok", {}, { used_percent: "72" }, { used_percent: -1 }, { used_percent: 101 }]) {
    assert.equal(readDisk(invalid), null, JSON.stringify(invalid));
  }
});

test("health: disk is read from the same body; missing → not_reported, API down → api_unreachable", async (t) => {
  let body = { status: "ok", checks: { queue: "ok", disk: { used_percent: 91.2, free_gb: 3.5, total_gb: 40 } } };
  let status = 200;
  mockFetch(t, () => jsonResponse(body, status));

  assert.deepEqual((await probeHealth("https://api.test/health")).disk, { usedPercent: 91.2, freeGb: 3.5, totalGb: 40 });

  body = { status: "ok", checks: { queue: "ok" } };
  assert.deepEqual((await probeHealth("https://api.test/health")).disk, { error: "not_reported" });

  status = 503;
  assert.deepEqual((await probeHealth("https://api.test/health")).disk, { error: "api_unreachable" });
});

test("website: HTTP 200 after redirects is up", async (t) => {
  const fetchMock = mockFetch(t, () => new Response("<html>", { status: 200 }));
  const result = await probeWebsite("https://site.test");
  assert.equal(result.up, true);
  assert.equal(typeof result.ms, "number");
  assert.equal(fetchMock.mock.calls[0].arguments[1].redirect, "follow");
});

test("website: HTTP 500 is down with the status as message", async (t) => {
  mockFetch(t, () => new Response("err", { status: 500 }));
  assert.deepEqual(
    { ...(await probeWebsite("https://site.test")), ms: undefined },
    { up: false, ms: undefined, msg: "HTTP 500" },
  );
});

test("website: network failure is down", async (t) => {
  mockFetch(t, () => {
    throw new TypeError("fetch failed");
  });
  assert.deepEqual(await probeWebsite("https://site.test"), { up: false, ms: null, msg: "network_error" });
});

test("health: ok without queue → api up, worker not_reported", async (t) => {
  mockFetch(t, () => jsonResponse({ data: { status: "ok", server_time: "x" } }));
  const { api, worker } = await probeHealth("https://api.test/health");
  assert.equal(api.up, true);
  assert.deepEqual(worker, { error: "not_reported" });
});

test("health: queue ok → worker up; queue down → worker down", async (t) => {
  let queue = "ok";
  mockFetch(t, () => jsonResponse({ data: { status: "ok", checks: { queue } } }));

  assert.equal((await probeHealth("https://api.test/health")).worker.up, true);
  queue = "down";
  const { api, worker } = await probeHealth("https://api.test/health");
  assert.equal(api.up, true);
  assert.equal(worker.up, false);
  assert.equal(worker.msg, "queue: down");
});

test("health: a queue object → worker up when its status is ok, down otherwise", async (t) => {
  let queue = { status: "ok", age_seconds: 8 };
  mockFetch(t, () => jsonResponse({ data: { status: "ok", checks: { queue } } }));

  assert.equal((await probeHealth("https://api.test/health")).worker.up, true);
  queue = { status: "fail", age_seconds: 900 };
  const { worker } = await probeHealth("https://api.test/health");
  assert.equal(worker.up, false);
  assert.equal(worker.msg, "queue: fail");
});

test("health: HTTP 503 with nothing useful in the body → api down, worker unknown", async (t) => {
  for (const response of [() => jsonResponse({ status: "error" }, 503), () => new Response("<html>", { status: 503 })]) {
    mockFetch(t, response);
    const { api, worker, disk } = await probeHealth("https://api.test/health");
    assert.equal(api.up, false);
    assert.equal(api.msg, "HTTP 503");
    assert.deepEqual(worker, { error: "api_unreachable" });
    assert.deepEqual(disk, { error: "api_unreachable" });
    t.mock.restoreAll();
  }
});

test("health: a Wafa / Dur Jewels 503 names the failed services and still gives worker and disk", async (t) => {
  const disk = { used_percent: 27.5, free_gb: 69.5, total_gb: 95.8 };
  let checks = { database: "fail", cache: "fail", queue: "ok", disk };
  mockFetch(t, () => jsonResponse({ status: "fail", checks }, 503));

  let result = await probeHealth("https://api.test/health");
  assert.equal(result.api.up, false);
  assert.equal(result.api.msg, "database fail, cache fail");
  assert.equal(result.worker.up, true);
  assert.equal(result.disk.usedPercent, 27.5);

  checks = { database: "ok", cache: "ok", queue: "fail", disk };
  result = await probeHealth("https://api.test/health");
  assert.equal(result.api.msg, "queue fail");
  assert.equal(result.worker.up, false);
});

test("health: an Ego 503 uses its own message and reads context.checks", async (t) => {
  const message = "الخادم يعمل لكن هذه الخدمات لا تستجيب: قاعدة البيانات. أبلغ مسؤول السيرفر.";
  mockFetch(t, () =>
    jsonResponse(
      { message, code: "SERVICE_UNAVAILABLE", context: { checks: { database: "failed", cache: "ok", queue: "ok" } } },
      503,
    ),
  );

  const { api, worker, disk } = await probeHealth("https://api.test/health");
  assert.equal(api.up, false);
  assert.equal(api.msg, message);
  assert.equal(worker.up, true);
  assert.deepEqual(disk, { error: "api_unreachable" });
});

test("health: our own 503 (DeepCode) uses error.message", async (t) => {
  mockFetch(t, () =>
    jsonResponse({ success: false, error: { message: "Database unavailable.", code: "DATABASE_UNAVAILABLE" } }, 503),
  );
  assert.equal((await probeHealth("https://api.test/health")).api.msg, "Database unavailable.");
});

test("health: a very long message is cut to 200 characters", async (t) => {
  mockFetch(t, () => jsonResponse({ message: "x".repeat(5000) }, 500));
  assert.equal((await probeHealth("https://api.test/health")).api.msg.length, 200);
});

test("health: waits 10 seconds for an answer, a website 8", async (t) => {
  mockFetch(t, () => jsonResponse({ status: "ok" }));
  const timeouts = [];
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => {
    timeouts.push(ms);
    return realSetTimeout(callback, ms, ...args);
  });

  await probeHealth("https://api.test/health");
  await probeWebsite("https://site.test");
  assert.deepEqual(timeouts, [10_000, 8_000]);
});

test("health: 200 but status not ok → api down", async (t) => {
  mockFetch(t, () => jsonResponse({ status: "degraded" }));
  const { api } = await probeHealth("https://api.test/health");
  assert.equal(api.up, false);
  assert.equal(api.msg, "status: degraded");
});

test("tcp: open port is up, closed port is down", async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const open = await probeTcp("127.0.0.1", port);
  assert.equal(open.up, true);
  assert.equal(typeof open.ms, "number");

  await new Promise((resolve) => server.close(resolve));
  const closed = await probeTcp("127.0.0.1", port);
  assert.equal(closed.up, false);
  assert.equal(closed.msg, "ECONNREFUSED");
});
