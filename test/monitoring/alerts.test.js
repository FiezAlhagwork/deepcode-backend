import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatConditionAlert,
  formatPartAlert,
  sendTelegram,
} from "../../src/features/monitoring/monitoring.alerts.js";
import { env } from "../../src/config/env.js";
import { jsonResponse, mockFetch } from "./helpers.js";

const project = { key: "ego", name: "Ego Delivery" };

test("sendTelegram posts the text to the configured chat", async (t) => {
  const fetchMock = mockFetch(t, () => jsonResponse({ ok: true }));

  assert.equal(await sendTelegram("hello"), true);

  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, "https://api.telegram.org/bottest-bot-token/sendMessage");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), { chat_id: "test-chat-id", text: "hello", disable_web_page_preview: true });
});

test("sendTelegram never throws and never logs the bot token", async (t) => {
  mockFetch(t, () => jsonResponse({ ok: false }, 401));
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));

  assert.equal(await sendTelegram("hello"), false);
  assert.ok(logs.some((line) => line.includes("401")));
  assert.ok(logs.every((line) => !line.includes("test-bot-token")));
});

test("sendTelegram logs Telegram's error description (never the token)", async (t) => {
  mockFetch(t, () => jsonResponse({ ok: false, error_code: 400, description: "Bad Request: chat not found" }, 400));
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));

  assert.equal(await sendTelegram("hello"), false);
  assert.deepEqual(logs, ["Telegram alert failed: telegram_rejected (HTTP 400) — Bad Request: chat not found"]);
});

test("sendTelegram is skipped when Telegram isn't configured", async (t) => {
  const fetchMock = mockFetch(t, () => jsonResponse({ ok: true }));
  const original = env.monitoring.telegramBotToken;
  env.monitoring.telegramBotToken = undefined;
  t.after(() => (env.monitoring.telegramBotToken = original));

  assert.equal(await sendTelegram("hello"), false);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("part alert texts", () => {
  assert.equal(formatPartAlert(project, "api", { type: "down" }, { msg: "HTTP 502" }), "🔴 Ego Delivery — API is DOWN\nHTTP 502");
  assert.equal(
    formatPartAlert(project, "web", { type: "recovered", downSince: 0 }, {}, 2 * 60 * 60_000 + 5 * 60_000),
    "🟢 Ego Delivery — Website is back UP (down for 2h 5min)",
  );
});

test("condition alert texts include the server numbers", () => {
  const server = { status: "running", cpu: 95.2, ram: 40 };
  assert.equal(
    formatConditionAlert(project, "cpu_high", { type: "down" }, server),
    "⚠️ Ego Delivery — CPU is high\nstatus: running · CPU 95.2% · RAM 40%",
  );
});

test("HardBrain-unreachable alert shows the reason, never the stale numbers", () => {
  const stale = { status: "running", cpu: 0, ram: 0, stale: true, lastError: "timeout" };
  assert.equal(
    formatConditionAlert(project, "hardbrain_unreachable", { type: "down" }, stale),
    "⚠️ Ego Delivery — HardBrain API unreachable\nreason: timeout",
  );
  assert.equal(
    formatConditionAlert(project, "hardbrain_unreachable", { type: "down" }, { error: "forbidden" }),
    "⚠️ Ego Delivery — HardBrain API unreachable\nreason: forbidden (check the HardBrain key's IP allowlist and its servers:read scope)",
  );
  assert.equal(
    formatConditionAlert(project, "hardbrain_unreachable", { type: "down" }, { error: "unauthorized" }),
    "⚠️ Ego Delivery — HardBrain API unreachable\nreason: unauthorized (check HB_KEY)",
  );
  assert.equal(
    formatConditionAlert(project, "hardbrain_unreachable", { type: "down" }, { error: "not_found" }),
    "⚠️ Ego Delivery — HardBrain API unreachable\nreason: not_found (check the HB_SVC_* id (the server's number from GET /servers))",
  );
  assert.equal(
    formatConditionAlert(project, "hardbrain_unreachable", { type: "recovered" }, { status: "running", cpu: 2, ram: 30 }),
    "✅ Ego Delivery — resolved: HardBrain API unreachable",
  );
});
