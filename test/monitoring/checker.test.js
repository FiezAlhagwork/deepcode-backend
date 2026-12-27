import { test } from "node:test";
import assert from "node:assert/strict";
import { createChecker } from "../../src/features/monitoring/monitoring.checker.js";
import { env } from "../../src/config/env.js";

const EGO = {
  key: "ego",
  name: "Ego Delivery",
  svcId: "svc-ego",
  checks: { web: "https://ego.test", api: "https://ego.test/api/v1/health", worker: true },
};
const ALDEK = {
  key: "aldek",
  name: "Aldek",
  svcId: "svc-aldek",
  checks: { web: "https://aldek.test/en/", api: null, worker: false },
};

const up = { up: true, ms: 100, msg: "" };
const runningServer = { status: "running", online: true, cpu: 10, ram: 40, stale: false, fetchedAt: 0 };

/** A checker with fully fake probes / HardBrain / storage / Telegram. */
const setup = ({ projects = [EGO, ALDEK] } = {}) => {
  const fake = {
    web: up,
    health: { api: up, worker: { up: true, ms: null, msg: "" } },
    ping: up,
    server: runningServer,
    saved: [],
    alerts: [],
    probedHosts: [],
    clock: 1_000_000,
  };

  const checker = createChecker({
    projects,
    probes: {
      probeWebsite: async () => fake.web,
      probeHealth: async () => fake.health,
      probeTcp: async (host, port) => {
        fake.probedHosts.push(`${host}:${port}`);
        return fake.ping;
      },
    },
    fetchServer: async () => fake.server,
    saveResults: async (rows) => fake.saved.push(...rows),
    notify: async (text) => fake.alerts.push(text),
    now: () => fake.clock,
  });

  const run = async () => {
    await checker.runOnce();
    fake.clock += 60_000;
  };

  return { checker, fake, run };
};

test("records every configured part and pings the web host on 443", async () => {
  const { checker, fake, run } = setup();
  await run();

  assert.deepEqual(
    fake.saved.map((row) => `${row.project}:${row.part}`).sort(),
    ["aldek:serverPing", "aldek:web", "ego:api", "ego:serverPing", "ego:web", "ego:worker"],
  );
  assert.deepEqual(fake.probedHosts.sort(), ["aldek.test:443", "ego.test:443"]);
  assert.equal(checker.view("ego", "api").up, true);
  assert.equal(checker.view("aldek", "api"), null);
  assert.deepEqual(fake.alerts, []);
});

test("alerts once after two failures in a row, then once on recovery", async () => {
  const { checker, fake, run } = setup({ projects: [ALDEK] });
  fake.web = { up: false, ms: null, msg: "HTTP 502" };

  await run();
  assert.deepEqual(fake.alerts, []);
  assert.equal(checker.view("aldek", "web").pending, true);

  await run();
  await run();
  assert.equal(fake.alerts.length, 1);
  assert.match(fake.alerts[0], /Aldek — Website is DOWN\nHTTP 502/);
  assert.equal(checker.view("aldek", "web").up, false);

  fake.web = up;
  await run();
  assert.equal(fake.alerts.length, 2);
  assert.match(fake.alerts[1], /Aldek — Website is back UP \(down for 3 min\)/);
});

test("worker not reported by the health endpoint → error, no history row, no alert", async () => {
  const { checker, fake, run } = setup({ projects: [EGO] });
  fake.health = { api: up, worker: { error: "not_reported" } };

  await run();
  await run();

  assert.deepEqual(checker.view("ego", "worker"), { error: "not_reported" });
  assert.ok(!fake.saved.some((row) => row.part === "worker"));
  assert.deepEqual(fake.alerts, []);
});

test("worker down from the queue check alerts after two checks", async () => {
  const { fake, run } = setup({ projects: [EGO] });
  fake.health = { api: up, worker: { up: false, ms: null, msg: "queue: down" } };

  await run();
  await run();

  assert.equal(fake.alerts.length, 1);
  assert.match(fake.alerts[0], /Ego Delivery — Worker is DOWN\nqueue: down/);
});

test("CPU / RAM above the limits and a stopped server alert (after two checks)", async () => {
  const { fake, run } = setup({ projects: [ALDEK] });
  fake.server = { ...runningServer, cpu: env.monitoring.cpuLimit + 1, ram: env.monitoring.ramLimit + 1 };

  await run();
  assert.deepEqual(fake.alerts, []);
  await run();
  assert.equal(fake.alerts.length, 2);
  assert.ok(fake.alerts.some((text) => text.includes("CPU is high")));
  assert.ok(fake.alerts.some((text) => text.includes("RAM is high")));

  fake.server = { ...runningServer, status: "stopped" };
  await run();
  await run();
  assert.ok(fake.alerts.some((text) => text.includes("Server is not running")));
  assert.ok(fake.alerts.some((text) => text.startsWith("✅ Aldek — resolved: CPU is high")));
});

test("HardBrain errors alert as unreachable; not_configured never alerts", async () => {
  const unreachable = setup({ projects: [ALDEK] });
  unreachable.fake.server = { error: "forbidden" };
  await unreachable.run();
  await unreachable.run();
  assert.equal(unreachable.fake.alerts.length, 1);
  assert.match(unreachable.fake.alerts[0], /HardBrain API unreachable/);

  const unconfigured = setup({ projects: [ALDEK] });
  unconfigured.fake.server = { error: "not_configured" };
  await unconfigured.run();
  await unconfigured.run();
  assert.deepEqual(unconfigured.fake.alerts, []);
});

test("a failing save doesn't stop alerts, and a failing project doesn't stop the others", async (t) => {
  t.mock.method(console, "error", () => {});
  const alerts = [];
  let clock = 0;
  const checker = createChecker({
    projects: [EGO, ALDEK],
    probes: {
      probeWebsite: async (url) => {
        if (url.includes("ego")) throw new Error("boom");
        return { up: false, ms: null, msg: "HTTP 500" };
      },
      probeHealth: async () => ({ api: up, worker: { up: true, ms: null, msg: "" } }),
      probeTcp: async () => up,
    },
    fetchServer: async () => runningServer,
    saveResults: async () => {
      throw new Error("db down");
    },
    notify: async (text) => alerts.push(text),
    now: () => (clock += 60_000),
  });

  await checker.runOnce();
  await checker.runOnce();

  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Aldek — Website is DOWN/);
});

test("ping goes to checks.ping when set, and is skipped when it's null", async () => {
  const PROXIED = { ...ALDEK, key: "jeeda", checks: { ...ALDEK.checks, ping: "203.0.113.7" } };
  const NO_PING = { ...ALDEK, key: "nop", checks: { ...ALDEK.checks, ping: null } };
  const { checker, fake, run } = setup({ projects: [PROXIED, NO_PING] });
  await run();

  assert.deepEqual(fake.probedHosts, ["203.0.113.7:443"]);
  assert.equal(checker.view("nop", "serverPing"), null);
  assert.ok(!fake.saved.some((row) => row.project === "nop" && row.part === "serverPing"));
});

const EGO_DISK = { ...EGO, checks: { ...EGO.checks, disk: true } };
const withDisk = (fake, usedPercent) => ({ ...fake.health, disk: { usedPercent, freeGb: 4, totalGb: 40 } });

test("disk: keeps the latest reading, warns once from 80% and once when it drops", async () => {
  const { checker, fake, run } = setup({ projects: [EGO_DISK] });

  fake.health = withDisk(fake, 79.9);
  await run();
  await run();
  assert.equal(checker.view("ego", "disk").usedPercent, 79.9);
  assert.ok(!fake.saved.some((row) => row.part === "disk"), "a disk reading is not an up/down result");
  assert.deepEqual(fake.alerts, []);

  fake.health = withDisk(fake, 80);
  await run();
  await run();
  await run();
  assert.deepEqual(fake.alerts, ["⚠️ Ego Delivery — Disk is almost full\nused 80% · 4 GB free of 40 GB"]);

  // Not reported for a while: shown as such, and no resolved alert.
  fake.health = { ...fake.health, disk: { error: "not_reported" } };
  await run();
  assert.deepEqual(checker.view("ego", "disk"), { error: "not_reported" });
  assert.equal(fake.alerts.length, 1);

  fake.health = withDisk(fake, 70);
  await run();
  assert.equal(fake.alerts.length, 2);
  assert.match(fake.alerts[1], /^✅ Ego Delivery — resolved: Disk is almost full/);
});

test("disk: warning, then urgent from 90%, then each level resolves", async () => {
  const { fake, run } = setup({ projects: [EGO_DISK] });
  for (const usedPercent of [85, 85, 90, 90, 85, 70]) {
    fake.health = withDisk(fake, usedPercent);
    await run();
  }
  assert.deepEqual(
    fake.alerts.map((text) => text.split("\n")[0]),
    [
      "⚠️ Ego Delivery — Disk is almost full",
      "🔴 Ego Delivery — Disk is critically full",
      "✅ Ego Delivery — resolved: Disk is critically full",
      "✅ Ego Delivery — resolved: Disk is almost full",
    ],
  );
});

test("disk: jumping past both levels (and back) sends one alert each way", async () => {
  const { fake, run } = setup({ projects: [EGO_DISK] });
  for (const usedPercent of [70, 92, 92, 70]) {
    fake.health = withDisk(fake, usedPercent);
    await run();
  }
  assert.deepEqual(
    fake.alerts.map((text) => text.split("\n")[0]),
    ["🔴 Ego Delivery — Disk is critically full", "✅ Ego Delivery — resolved: Disk is almost full"],
  );
});

test("a dead worker that fails the health endpoint sends one alert, not two", async () => {
  const { checker, fake, run } = setup({ projects: [EGO] });
  const healthy = fake.health;
  fake.health = {
    api: { up: false, ms: 50, msg: "queue fail" },
    worker: { up: false, ms: null, msg: "queue: fail" },
  };
  await run();
  await run();
  assert.equal(checker.view("ego", "worker").up, false);
  assert.deepEqual(fake.alerts, ["🔴 Ego Delivery — API is DOWN\nqueue fail"]);

  fake.health = healthy;
  await run();
  assert.equal(fake.alerts.length, 2);
  assert.match(fake.alerts[1], /^🟢 Ego Delivery — API is back UP/);
});

test("a dead worker behind a healthy API still sends its own alert", async () => {
  const { fake, run } = setup({ projects: [EGO] });
  fake.health = { api: up, worker: { up: false, ms: null, msg: "queue: fail" } };
  await run();
  await run();
  assert.deepEqual(fake.alerts, ["🔴 Ego Delivery — Worker is DOWN\nqueue: fail"]);
});

test("disk: a reading older than 3 intervals is stale; projects without disk have none", async () => {
  const { checker, fake, run } = setup({ projects: [EGO_DISK, ALDEK] });
  fake.health = { ...fake.health, disk: { usedPercent: 50, freeGb: null, totalGb: null } };
  await run();

  assert.equal(checker.view("ego", "disk").stale, false);
  assert.equal(checker.view("aldek", "disk"), null);

  fake.clock += 4 * 60_000;
  const view = checker.view("ego", "disk");
  assert.equal(view.stale, true);
  assert.ok(view.lastCheckedAt);
});

/** An in-memory stand-in for the MongoDB down-state store. */
const memoryStore = (entries = []) => {
  const store = {
    entries,
    saves: 0,
    load: async () => store.entries,
    save: async (next) => {
      store.saves += 1;
      store.entries = next;
    },
  };
  return store;
};

const restartable = (store, fake) => {
  const checker = createChecker({
    projects: [ALDEK],
    probes: { probeWebsite: async () => fake.web, probeHealth: async () => null, probeTcp: async () => up },
    fetchServer: async () => fake.server,
    saveResults: async () => {},
    notify: async (text) => fake.alerts.push(text),
    downStore: store,
    now: () => fake.clock,
  });
  const runOnce = async () => {
    fake.clock += 60_000;
    await checker.runOnce();
  };
  return { runOnce, view: checker.view };
};

test("an outage survives a restart: no second DOWN, and the recovery is still sent", async () => {
  const store = memoryStore();
  const fake = { web: { up: false, ms: null, msg: "timeout" }, server: runningServer, alerts: [], clock: 0 };

  const before = restartable(store, fake);
  await before.runOnce();
  await before.runOnce();
  assert.equal(fake.alerts.length, 1);
  assert.deepEqual(store.entries, [{ id: "part:aldek:web", downSince: 60_000 }]);

  // Restart: a new checker with the same store, the site still down.
  const after = restartable(store, fake);
  await after.runOnce();
  await after.runOnce();
  assert.equal(fake.alerts.length, 1, "no repeated DOWN alert");
  assert.equal(after.view("aldek", "web").up, false);

  fake.web = up;
  await after.runOnce();
  assert.equal(fake.alerts.length, 2);
  assert.match(fake.alerts[1], /Aldek — Website is back UP \(down for 4 min\)/);
  assert.deepEqual(store.entries, []);
});

test("conditions are restored too, and the store is only written when the set changes", async () => {
  const store = memoryStore([{ id: "condition:aldek:cpu_high", downSince: 0 }]);
  const fake = { web: up, server: runningServer, alerts: [], clock: 0 };
  const checker = restartable(store, fake);

  await checker.runOnce();
  assert.deepEqual(fake.alerts, ["✅ Aldek — resolved: CPU is high\nstatus: running · CPU 10% · RAM 40%"]);
  await checker.runOnce();
  await checker.runOnce();
  assert.equal(store.saves, 1);
});

test("saved entries for projects no longer configured are dropped", async () => {
  const store = memoryStore([{ id: "part:gone:web", downSince: 0 }]);
  const fake = { web: up, server: runningServer, alerts: [], clock: 0 };
  await restartable(store, fake).runOnce();
  assert.deepEqual(store.entries, []);
  assert.deepEqual(fake.alerts, []);
});

test("a failed read of the saved state never overwrites it", async (t) => {
  t.mock.method(console, "error", () => {});
  const store = memoryStore([{ id: "part:aldek:web", downSince: 0 }]);
  const realLoad = store.load;
  store.load = async () => {
    throw new Error("db down");
  };
  const fake = { web: up, server: runningServer, alerts: [], clock: 0 };
  const checker = restartable(store, fake);

  await checker.runOnce();
  assert.equal(store.saves, 0);

  store.load = realLoad;
  await checker.runOnce();
  assert.equal(store.saves, 1);
  assert.deepEqual(store.entries, []);
});
