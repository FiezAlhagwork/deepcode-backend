import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getOverview } from "../../src/features/monitoring/monitoring.service.js";
import { checker } from "../../src/features/monitoring/monitoring.checker.js";
import { clearHardbrainCache, getServer } from "../../src/features/monitoring/monitoring.hardbrain.js";
import { clearUptimeCache, toUptimeMap } from "../../src/features/monitoring/monitoring.history.js";
import { MonitorCheck } from "../../src/features/monitoring/monitoring.model.js";
import { hbBody, mockFetch, hardbrain } from "./helpers.js";

beforeEach(() => {
  clearHardbrainCache();
  clearUptimeCache();
});

const upView = { up: true, ms: 150, msg: "", stale: false, checkedAt: Date.now() };
const diskView = { usedPercent: 40, freeGb: 60, totalGb: 100, stale: false, checkedAt: Date.now() };

/** Fakes the checker's state and the uptime aggregation for one test. */
const fakeSources = (t, { views = {}, uptimeGroups = [] } = {}) => {
  t.mock.method(checker, "view", (project, part) => views[`${project}:${part}`] ?? (part === "disk" ? diskView : upView));
  t.mock.method(MonitorCheck, "aggregate", async () => uptimeGroups);
};

test("toUptimeMap turns up/total counts into percentages", () => {
  assert.deepEqual(
    toUptimeMap([
      { _id: { project: "ego", part: "api" }, total: 1440, up: 1439 },
      { _id: { project: "aldek", part: "web" }, total: 10, up: 10 },
    ]),
    { "ego:api": 99.93, "aldek:web": 100 },
  );
});

test("returns all projects in order; website-only projects have api/worker/disk null", async (t) => {
  mockFetch(t, hardbrain({ hbDefault: hbBody({ cpu: 12.4, usedGb: 4.94, totalGb: 12 }) }));
  fakeSources(t, { uptimeGroups: [{ _id: { project: "ego", part: "api" }, total: 1440, up: 1439 }] });

  const overview = await getOverview();

  assert.deepEqual(overview.map((p) => p.key), ["ego", "aldek", "karim", "wafacard", "durjewels", "jeeda", "deepcode", "deepcodemail", "smartlife"]);
  const [ego, aldek, karim, wafacard, durjewels, jeeda, deepcode, deepcodemail, smartlife] = overview;
  assert.equal(wafacard.api.up, true);
  assert.equal(wafacard.worker.up, true);
  assert.deepEqual(wafacard.disk, { usedPercent: 40, freeGb: 60, totalGb: 100, stale: false });
  assert.deepEqual(ego.disk, { usedPercent: 40, freeGb: 60, totalGb: 100, stale: false });

  assert.equal(ego.health, "green");
  assert.deepEqual(ego.server, {
    status: "running", online: true, cpu: 12.4, ram: 41.2, ramUsedGb: 4.9, ramTotalGb: 12, stale: false,
  });
  assert.deepEqual(ego.api, { up: true, ms: 150, msg: "", stale: false, uptime24h: 99.93 });
  assert.equal(ego.worker.up, true);
  assert.equal(ego.web.uptime24h, null);
  assert.equal("checkedAt" in ego.web, false);
  assert.ok(!Number.isNaN(Date.parse(ego.updatedAt)));

  for (const project of [aldek, karim, jeeda, deepcodemail]) {
    assert.equal(project.api, null);
    assert.equal(project.worker, null);
    assert.equal(project.disk, null);
    assert.equal(project.web.up, true);
  }
  assert.equal(jeeda.serverPing.up, true);
  // Our own server: no self-ping; its own health endpoint gives api + disk, no worker.
  assert.equal(deepcode.serverPing, null);
  assert.equal(deepcode.server.status, "running");
  assert.equal(deepcode.api.up, true);
  assert.equal(deepcode.worker, null);
  assert.equal(deepcode.disk.usedPercent, 40);
  // API + disk, but no queue worker.
  assert.equal(durjewels.serverPing.up, true);
  assert.equal(durjewels.api.up, true);
  assert.equal(durjewels.worker, null);
  assert.equal(durjewels.disk.usedPercent, 40);
  // API + worker + disk, pinged by its domain.
  assert.equal(smartlife.serverPing.up, true);
  assert.equal(smartlife.api.up, true);
  assert.equal(smartlife.worker.up, true);
  assert.equal(smartlife.disk.usedPercent, 40);
});

test("a disk reading above 90% turns the card red", async (t) => {
  mockFetch(t, hardbrain());
  fakeSources(t, { views: { "ego:disk": { ...diskView, usedPercent: 96.5 } } });
  const [ego] = await getOverview();
  assert.equal(ego.disk.usedPercent, 96.5);
  assert.equal(ego.health, "red");
});

test("never returns HardBrain uptime or any credential", async (t) => {
  mockFetch(t, hardbrain());
  fakeSources(t);
  const json = JSON.stringify(await getOverview());

  assert.ok(!json.includes("5208"));
  assert.ok(!json.includes("test-hb-key"));
});

test("a wrong HB key only breaks the server part; the checks still show", async (t) => {
  t.mock.method(console, "error", () => {});
  mockFetch(t, hardbrain({ hbDefault: { httpStatus: 401 } }));
  fakeSources(t);

  const [ego] = await getOverview();

  assert.deepEqual(ego.server, { error: "unauthorized" });
  assert.equal(ego.web.up, true);
  assert.equal(ego.api.up, true);
  assert.equal(ego.health, "yellow");
});

test("stale server data is shown as stale, without the internal lastError", async (t) => {
  t.mock.method(console, "error", () => {});
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  let failing = false;
  mockFetch(t, (url) => (failing ? hardbrain({ hbDefault: { httpStatus: 502 } })(url) : hardbrain()(url)));
  fakeSources(t);

  await getOverview();
  failing = true;
  clock += 60_000; // past the 30s HardBrain cache TTL
  await getServer("9"); // the checker's next HardBrain call fails
  const [ego] = await getOverview();

  assert.equal(ego.server.stale, true);
  assert.equal(ego.server.status, "running");
  assert.ok(ego.server.lastSuccessAt);
  assert.equal("lastError" in ego.server, false);
  assert.equal("fetchedAt" in ego.server, false);
  assert.equal(ego.health, "yellow");
});

test("before the first check (or checker off), parts are no_data and server still shows", async (t) => {
  mockFetch(t, hardbrain());
  t.mock.method(checker, "view", () => null);
  t.mock.method(MonitorCheck, "aggregate", async () => []);

  const [ego] = await getOverview();

  assert.equal(ego.server.status, "running");
  assert.deepEqual(ego.web, { error: "no_data" });
  assert.equal(ego.health, "yellow");
});

test("uptime aggregation failure doesn't break the overview", async (t) => {
  mockFetch(t, hardbrain());
  t.mock.method(checker, "view", () => upView);
  t.mock.method(MonitorCheck, "aggregate", async () => {
    throw new Error("db down");
  });

  const [ego] = await getOverview();
  assert.equal(ego.web.uptime24h, null);
  assert.equal(ego.health, "green");
});

test("a down API turns the card red; worker not reported turns it yellow", async (t) => {
  mockFetch(t, hardbrain());
  fakeSources(t, {
    views: {
      "ego:api": { up: false, ms: null, msg: "HTTP 502", stale: false, checkedAt: Date.now() },
      "aldek:web": upView,
    },
  });
  let [ego] = await getOverview();
  assert.equal(ego.health, "red");
  assert.equal(ego.api.msg, "HTTP 502");

  t.mock.restoreAll();
  clearHardbrainCache();
  clearUptimeCache();
  mockFetch(t, hardbrain());
  fakeSources(t, { views: { "ego:worker": { error: "not_reported" } } });
  [ego] = await getOverview();
  assert.deepEqual(ego.worker, { error: "not_reported" });
  assert.equal(ego.health, "yellow");
});

test("the dashboard reuses the checker's latest HardBrain result instead of asking again", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const fetchMock = mockFetch(t, hardbrain());
  fakeSources(t);

  await getServer("9"); // the checker
  const calls = fetchMock.mock.callCount();
  clock += 45_000; // past the 30s cache TTL, but recent
  const [ego] = await getOverview();

  assert.equal(ego.server.status, "running");
  assert.ok(!fetchMock.mock.calls.slice(calls).some((call) => call.arguments[0].includes("/servers/9")));
});
