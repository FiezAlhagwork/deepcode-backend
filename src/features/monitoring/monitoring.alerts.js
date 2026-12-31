import { env } from "../../config/env.js";
import { timedFetch, UpstreamError } from "./monitoring.fetch.js";

/**
 * Calls one Telegram Bot API method and resolves to its `result`. Throws
 * `UpstreamError` (`telegram_rejected` with Telegram's `description` and,
 * on 429, `retryAfter` seconds; or `timeout` / `network_error`). The bot
 * token is part of the request URL, so the URL is never logged or attached.
 */
export const callTelegram = (method, payload, timeoutMs) =>
  timedFetch(
    `https://api.telegram.org/bot${env.monitoring.telegramBotToken}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    async (response) => {
      const body = await response.json().catch(() => null);
      if (response.ok) return body?.result ?? null;
      const error = new UpstreamError("telegram_rejected", response.status);
      error.description = typeof body?.description === "string" ? body.description : null;
      error.retryAfter = Number(body?.parameters?.retry_after) || null;
      throw error;
    },
    timeoutMs,
  );

/** How a failed Telegram call is logged: reason, status and Telegram's description — never the URL. */
export const describeTelegramError = (error) =>
  `${error.reason ?? "unknown"}` +
  (error.status ? ` (HTTP ${error.status})` : "") +
  (error.description ? ` — ${error.description}` : "");

/**
 * Sends one Telegram message to TELEGRAM_CHAT_ID. Never throws — a failed
 * alert must not break the checker. Skips silently when Telegram isn't
 * configured.
 */
export const sendTelegram = async (text) => {
  const { telegramBotToken, telegramChatId } = env.monitoring;
  if (!telegramBotToken || !telegramChatId) return false;

  try {
    await callTelegram("sendMessage", { chat_id: telegramChatId, text, disable_web_page_preview: true });
    return true;
  } catch (error) {
    console.error(`Telegram alert failed: ${describeTelegramError(error)}`);
    return false;
  }
};

const PART_LABELS = { web: "Website", api: "API", worker: "Worker", serverPing: "Server (ping)" };

const CONDITION_LABELS = {
  not_running: "Server is not running",
  cpu_high: "CPU is high",
  ram_high: "RAM is high",
  hardbrain_unreachable: "HardBrain API unreachable",
  disk_high: "Disk is almost full",
  disk_critical: "Disk is critically full",
};

// What to check for the HardBrain failures that point at our own setup.
const HARDBRAIN_REASON_HINTS = {
  forbidden: "check the HardBrain key's IP allowlist and its servers:read scope",
  unauthorized: "check HB_KEY",
  not_found: "check the HB_SVC_* id (the server's number from GET /servers)",
};

const formatDuration = (ms) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}min`;
};

/** Message for a probe part going down / recovering. */
export const formatPartAlert = (project, part, transition, { msg = "" } = {}, now = Date.now()) =>
  transition.type === "down"
    ? `🔴 ${project.name} — ${PART_LABELS[part] ?? part} is DOWN${msg ? `\n${msg}` : ""}`
    : `🟢 ${project.name} — ${PART_LABELS[part] ?? part} is back UP` +
      (transition.downSince != null ? ` (down for ${formatDuration(now - transition.downSince)})` : "");

/**
 * Why HardBrain failed (`timeout`, `forbidden`, ...), plus a hint for the
 * reasons that point at our own setup. Never the last cached CPU/RAM: those
 * numbers are old by definition and contradict "unreachable".
 */
const hardbrainReason = (server) => {
  const reason = server.error ?? server.lastError;
  if (!reason) return "";
  const hint = HARDBRAIN_REASON_HINTS[reason];
  return `\nreason: ${reason}${hint ? ` (${hint})` : ""}`;
};

/**
 * Message for a condition (cpu_high, disk_high, ...) starting / clearing.
 * `source` is the HardBrain server, or the disk reading for `disk_high` /
 * `disk_critical`.
 */
export const formatConditionAlert = (project, condition, transition, source = {}) => {
  const label = CONDITION_LABELS[condition] ?? condition;

  if (condition === "disk_high" || condition === "disk_critical") {
    const icon = condition === "disk_critical" ? "🔴" : "⚠️";
    const free = source.freeGb != null && source.totalGb != null ? ` · ${source.freeGb} GB free of ${source.totalGb} GB` : "";
    return transition.type === "down"
      ? `${icon} ${project.name} — ${label}\nused ${source.usedPercent}%${free}`
      : `✅ ${project.name} — resolved: ${label}\nused ${source.usedPercent}%${free}`;
  }

  if (condition === "hardbrain_unreachable") {
    return transition.type === "down"
      ? `⚠️ ${project.name} — ${label}${hardbrainReason(source)}`
      : `✅ ${project.name} — resolved: ${label}`;
  }

  const details =
    source.status != null || source.cpu != null || source.ram != null
      ? `\nstatus: ${source.status ?? "?"} · CPU ${source.cpu ?? "?"}% · RAM ${source.ram ?? "?"}%`
      : "";
  return transition.type === "down"
    ? `⚠️ ${project.name} — ${label}${details}`
    : `✅ ${project.name} — resolved: ${label}${details}`;
};
