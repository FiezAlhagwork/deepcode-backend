import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {
  parseHealthBody,
  probeHealth,
  probeTcp,
  probeWebsite,
} from "../../src/features/monitoring/monitoring.probes.js";
import { jsonResponse, mockFetch } from "./helpers.js";

test("parseHealthBody reads the Wafacard (top-level) shape", () => {
  assert.deepEqual(
    parseHealthBody({ status: "ok", checks: { database: "ok", cache: "ok", queue: "ok" } }),
    { status: "ok", queue: "ok" },
  );
});

test("parseHealthBody reads the Ego (data-wrapped) shape, with and without queue", () => {
  assert.deepEqual(parseHealthBody({ data: { status: "ok", server_time: "x" } }), { status: "ok", queue: undefined });
  assert.deepEqual(parseHealthBody({ data: { status: "ok", checks: { queue: "down" } } }), { status: "ok", queue: "down" });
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

test("health: HTTP 503 → api down, worker unknown", async (t) => {
  mockFetch(t, () => jsonResponse({ status: "error" }, 503));
  const { api, worker } = await probeHealth("https://api.test/health");
  assert.equal(api.up, false);
  assert.equal(api.msg, "HTTP 503");
  assert.deepEqual(worker, { error: "api_unreachable" });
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
