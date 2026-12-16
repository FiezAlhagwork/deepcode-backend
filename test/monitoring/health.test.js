import { test } from "node:test";
import assert from "node:assert/strict";
import { computeHealth } from "../../src/features/monitoring/monitoring.service.js";

const up = { up: true, ms: 100, uptime24h: 100, stale: false };
const down = { up: false, ms: null, uptime24h: 98, stale: false };
const server = (overrides = {}) => ({ status: "running", online: true, cpu: 10, ram: 40, stale: false, ...overrides });

const healthy = (overrides = {}) => ({
  server: server(),
  serverPing: up,
  api: up,
  worker: up,
  web: up,
  ...overrides,
});

test("green when everything is up and within limits", () => {
  assert.equal(computeHealth(healthy()), "green");
});

test("green for a website-only project (api/worker null)", () => {
  assert.equal(computeHealth(healthy({ api: null, worker: null })), "green");
});

test("green with disk below 85% or no disk row", () => {
  assert.equal(computeHealth(healthy({ disk: { usedPercent: 85, stale: false } })), "green");
  assert.equal(computeHealth(healthy({ disk: null })), "green");
});

test("green when a monitor is pending (counts as up)", () => {
  assert.equal(computeHealth(healthy({ web: { ...up, pending: true } })), "green");
});

for (const [label, overrides] of [
  ["server not running", { server: server({ status: "stopped" }) }],
  ["server ping down", { serverPing: down }],
  ["api down", { api: down }],
  ["web down", { web: down }],
  ["disk above 95", { disk: { usedPercent: 95.1, stale: false } }],
  ["stale server data that says stopped", { server: server({ status: "stopped", stale: true }) }],
]) {
  test(`red when ${label}`, () => {
    assert.equal(computeHealth(healthy(overrides)), "red");
  });
}

for (const [label, overrides] of [
  ["worker down", { worker: down }],
  ["disk above 85", { disk: { usedPercent: 86, stale: false } }],
  ["disk not reported", { disk: { error: "not_reported" } }],
  ["CPU above 80", { server: server({ cpu: 80.1 }) }],
  ["RAM above 80", { server: server({ ram: 85 }) }],
  ["server data stale", { server: server({ stale: true }) }],
  ["server errored", { server: { error: "unauthorized" } }],
  ["a monitor errored", { api: { error: "no_data" } }],
  ["a monitor stale", { web: { ...up, stale: true } }],
]) {
  test(`yellow when ${label}`, () => {
    assert.equal(computeHealth(healthy(overrides)), "yellow");
  });
}

test("CPU/RAM exactly 80 is still green", () => {
  assert.equal(computeHealth(healthy({ server: server({ cpu: 80, ram: 80 }) })), "green");
});

test("red wins over yellow", () => {
  assert.equal(computeHealth(healthy({ web: down, worker: down, server: server({ cpu: 95 }) })), "red");
});
