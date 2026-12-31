import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBot,
  formatProblems,
  formatProject,
  formatStatus,
  parseCommand,
} from "../../src/features/monitoring/monitoring.bot.js";
import { computeHealth, healthReasons } from "../../src/features/monitoring/monitoring.service.js";

const NOW = Date.parse("2026-12-31T12:00:00Z");
const up = (extra = {}) => ({ up: true, ms: 120, msg: "", stale: false, uptime24h: 100, ...extra });
const runningServer = { status: "running", online: true, cpu: 2.6, ram: 26.4, ramUsedGb: 3.2, ramTotalGb: 12, stale: false };

/** One overview entry, with `health` computed like the real overview. */
const project = (key, name, parts = {}) => {
  const entry = {
    key,
    name,
    server: runningServer,
    serverPing: up({ uptime24h: null }),
    api: null,
    worker: null,
    disk: null,
    web: up(),
    updatedAt: new Date(NOW - 20_000).toISOString(),
    ...parts,
  };
  return { ...entry, health: computeHealth(entry) };
};

const EGO = project("ego", "Ego Delivery", {
  api: up(),
  worker: up({ ms: null, uptime24h: null }),
  disk: { usedPercent: 14.8, freeGb: 82.4, totalGb: 96.7, stale: false },
});
const PROJECTS = [
  { key: "ego", name: "Ego Delivery" },
  { key: "wafacard", name: "Wafa" },
  { key: "deepcodemail", name: "DeepCode Mail" },
];

test("/status: one line per project with its colour and reasons, then CPU / RAM / disk", () => {
  const egoDown = project("ego", "Ego Delivery", {
    web: up({ up: false, msg: "timeout" }),
    disk: { usedPercent: 14.8, freeGb: 82.4, totalGb: 96.7, stale: false },
  });
  const text = formatStatus([egoDown, project("aldek", "Aldek")], NOW);

  assert.equal(
    text,
    [
      "🔴 Ego Delivery — Website down (timeout)",
      "CPU 2.6% · RAM 26.4% (3.2/12 GB) · Disk 14.8%",
      "",
      "🟢 Aldek",
      "CPU 2.6% · RAM 26.4% (3.2/12 GB)",
      "",
      "updated 20s ago",
    ].join("\n"),
  );
});

test("/status: a stopped server and an unreadable server say so instead of numbers", () => {
  const stopped = project("karim", "Karim Travel", { server: { ...runningServer, status: "stopped", cpu: null, ram: null } });
  const unknown = project("wafacard", "Wafa", { server: { error: "timeout" } });
  const text = formatStatus([stopped, unknown], NOW);

  assert.match(text, /🔴 Karim Travel — Server stopped\nServer stopped/);
  assert.match(text, /🟡 Wafa — Server: timeout\nServer: timeout/);
});

test("/problems lists only the projects that need attention", () => {
  const hot = project("jeeda", "Jeeda", { server: { ...runningServer, cpu: 99.5 } });
  assert.equal(formatProblems([EGO, hot], NOW), "🟡 Jeeda — CPU 99.5%\nCPU 99.5% · RAM 26.4% (3.2/12 GB)\n\nupdated 20s ago");
  assert.equal(formatProblems([EGO], NOW), "✅ All projects are fine.\n\nupdated 20s ago");
});

test("/<project> shows every part in detail", () => {
  assert.equal(
    formatProject(EGO, NOW),
    [
      "🟢 Ego Delivery",
      "Server: running · CPU 2.6% · RAM 26.4% (3.2/12 GB)",
      "Website: up · 120 ms · 100% (24h)",
      "API: up · 120 ms · 100% (24h)",
      "Worker: up",
      "Ping: up · 120 ms",
      "Disk: 14.8% used · 82.4 of 96.7 GB free",
      "",
      "updated 20s ago",
    ].join("\n"),
  );
});

test("every non-green project has at least one reason, and a green one has none", () => {
  const cases = [
    {},
    { server: { error: "no_data" } },
    { server: { ...runningServer, ram: 81 } },
    { worker: up({ up: false, msg: "queue: fail" }) },
    { disk: { usedPercent: 85 } },
    { disk: { usedPercent: 95 } },
    { disk: { error: "not_reported" } },
    { api: up({ up: false, msg: "HTTP 503" }) },
    { web: up({ stale: true }) },
  ];
  for (const parts of cases) {
    const entry = project("x", "X", parts);
    const { red, yellow } = healthReasons(entry);
    if (entry.health === "green") assert.deepEqual([...red, ...yellow], [], JSON.stringify(parts));
    else assert.ok((entry.health === "red" ? red : yellow).length > 0, JSON.stringify(parts));
  }
  assert.deepEqual(healthReasons(project("x", "X", { server: { error: "no_data" } })).yellow, ["Server: not checked yet"]);
});

test("/status with every project failing and long messages stays under Telegram's limit", () => {
  const msg = "x".repeat(200);
  const failing = Array.from({ length: 8 }, (_, i) =>
    project(`p${i}`, `Project ${i}`, {
      server: { error: "upstream_unavailable" },
      serverPing: up({ up: false, msg }),
      api: up({ up: false, msg }),
      worker: up({ up: false, msg }),
      web: up({ up: false, msg }),
      disk: { usedPercent: 99, freeGb: 1, totalGb: 100 },
    }),
  );
  assert.ok(formatStatus(failing, NOW).length <= 4096);
});

test("parseCommand accepts /cmd@BotName, capitals and trailing text", () => {
  assert.equal(parseCommand("/status"), "status");
  assert.equal(parseCommand("  /Status@DeepCodeBot now"), "status");
  assert.equal(parseCommand("status"), null);
  assert.equal(parseCommand(undefined), null);
});

/** A bot with fake Telegram calls. */
const setup = ({ overview = [EGO], chatId = "-100", sleep = async () => {} } = {}) => {
  const sent = [];
  const polls = [];
  let updates = [];
  const call = async (method, payload) => {
    if (method === "sendMessage") {
      if (payload.text.includes("FAIL")) throw new Error("send failed");
      sent.push(payload);
    }
    if (method === "getUpdates") {
      polls.push(payload);
      const batch = updates;
      updates = [];
      return batch;
    }
    return true;
  };
  const bot = createBot({ call, overview: async () => overview, chatId, projects: PROJECTS, nowMs: () => NOW, sleep });
  const message = (text, extra = {}) => ({ chat: { id: -100 }, date: NOW / 1000 - 5, text, ...extra });
  return { bot, sent, polls, message, queue: (list) => (updates = list) };
};

test("answers commands from the configured chat only", async () => {
  const { bot, sent, message } = setup();

  await bot.handle(message("/status", { chat: { id: 12345 } }));
  assert.equal(sent.length, 0, "another chat gets nothing");

  await bot.handle(message("/status"));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, "-100");
  assert.match(sent[0].text, /^🟢 Ego Delivery/);
  assert.equal("parse_mode" in sent[0], false);
});

test("ignores messages older than two minutes (e.g. sent while the bot was down)", async () => {
  const { bot, sent, message } = setup();
  await bot.handle(message("/status", { date: NOW / 1000 - 600 }));
  assert.equal(sent.length, 0);
});

test("project commands use the short aliases too; unknown commands get the help", async () => {
  const wafa = project("wafacard", "Wafa");
  const { bot, sent, message } = setup({ overview: [EGO, wafa] });

  await bot.handle(message("/wafa"));
  await bot.handle(message("/wafacard"));
  await bot.handle(message("/nope"));
  await bot.handle(message("hello"));

  assert.equal(sent.length, 3);
  assert.match(sent[0].text, /^🟢 Wafa\nServer: running/);
  assert.equal(sent[0].text, sent[1].text);
  assert.match(sent[2].text, /^Unknown command \/nope\.[\s\S]*\/mail — DeepCode Mail in detail/);
});

test("the offset moves past a message whose handling failed, and the next one still works", async (t) => {
  t.mock.method(console, "error", () => {});
  const failing = project("ego", "FAIL", {});
  const { bot, sent, polls, message, queue } = setup({ overview: [failing] });

  queue([
    { update_id: 10, message: message("/status") },
    { update_id: 11, message: message("/help") },
  ]);
  await bot.pollOnce();
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^\/status/);

  await bot.pollOnce();
  assert.equal(polls[1].offset, 12);
  assert.equal(polls[0].timeout, 25);
  assert.deepEqual(polls[0].allowed_updates, ["message"]);
});

test("polling errors wait before retrying (Telegram's retry_after on 429) and log once per streak", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));
  const waits = [];
  let polls = 0;
  let bot;
  const call = async (method) => {
    if (method !== "getUpdates") return true;
    polls += 1;
    const error = Object.assign(new Error("x"), { reason: "telegram_rejected", status: 429, retryAfter: polls === 1 ? 7 : null });
    throw error;
  };
  const sleep = async (ms) => {
    waits.push(ms);
    if (waits.length === 3) bot.stop();
  };
  bot = createBot({ call, overview: async () => [], chatId: "1", projects: PROJECTS, sleep });

  bot.start();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(waits, [7000, 15000, 30000]);
  assert.equal(logs.filter((line) => line.includes("polling failed")).length, 1);
});
