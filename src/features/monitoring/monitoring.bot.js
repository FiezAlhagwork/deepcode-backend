import { env } from "../../config/env.js";
import { PROJECTS } from "./monitoring.config.js";
import { getOverview, healthReasons } from "./monitoring.service.js";
import { callTelegram, describeTelegramError } from "./monitoring.alerts.js";
import { monitoringRunsHere } from "./monitoring.checker.js";

/**
 * Telegram commands: the owner asks the alert bot for the current state
 * (/status, /problems, /<project>, /help) instead of opening the dashboard.
 *
 * Long polling (`getUpdates`), so nothing new is exposed on the server. Only
 * TELEGRAM_CHAT_ID gets answers; anyone else is ignored silently. Replies are
 * plain text (no parse_mode), since health messages can contain any
 * character. The data is the same as GET /api/monitoring/overview.
 */

const POLL_SECONDS = 25;
const POLL_TIMEOUT_MS = (POLL_SECONDS + 10) * 1000;
// Telegram keeps messages while the bot is down; don't answer old ones after a restart.
const MAX_MESSAGE_AGE_SECONDS = 120;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000];
const TELEGRAM_TEXT_LIMIT = 4096;
const REASON_LIMIT = 80;

// Shorter names for the menu and for typing.
const ALIASES = { wafacard: "wafa", deepcodemail: "mail" };
const ICONS = { green: "🟢", yellow: "🟡", red: "🔴" };

const cut = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

const errorText = (error) => (error === "no_data" ? "not checked yet" : error.replaceAll("_", " "));

const ago = (iso, nowMs) => {
  if (!iso) return "no checks yet";
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (seconds < 90) return `updated ${seconds}s ago`;
  return `updated ${Math.round(seconds / 60)} min ago`;
};

const oldestUpdate = (projects) =>
  projects
    .map((project) => project.updatedAt)
    .filter(Boolean)
    .sort()[0] ?? null;

const reasonsOf = (project) => {
  const { red, yellow } = healthReasons(project);
  return [...red, ...yellow].map((reason) => cut(reason, REASON_LIMIT));
};

/** "CPU 2.6% · RAM 26.4% (3.2/12 GB) · Disk 14.8%" — or what's known about the server. */
const numbersLine = ({ server, disk }) => {
  const items = [];
  if (server?.error) items.push(`Server: ${errorText(server.error)}`);
  else if (server && server.status !== "running") items.push(`Server ${server.status ?? "state unknown"}`);
  else if (server) {
    items.push(`CPU ${server.cpu ?? "?"}%`);
    items.push(`RAM ${server.ram ?? "?"}% (${server.ramUsedGb}/${server.ramTotalGb} GB)`);
  }
  if (disk && !disk.error) items.push(`Disk ${disk.usedPercent}%`);
  return items.join(" · ");
};

const summary = (project) => {
  const reasons = reasonsOf(project);
  const head = `${ICONS[project.health] ?? "⚪"} ${project.name}${reasons.length ? ` — ${reasons.join(", ")}` : ""}`;
  const numbers = numbersLine(project);
  return numbers ? `${head}\n${numbers}` : head;
};

export const formatStatus = (projects, nowMs = Date.now()) =>
  `${projects.map(summary).join("\n\n")}\n\n${ago(oldestUpdate(projects), nowMs)}`;

export const formatProblems = (projects, nowMs = Date.now()) => {
  const problems = projects.filter((project) => project.health !== "green");
  const body = problems.length ? problems.map(summary).join("\n\n") : "✅ All projects are fine.";
  return `${body}\n\n${ago(oldestUpdate(projects), nowMs)}`;
};

const partLine = (label, part) => {
  if (!part) return null;
  if (part.error) return `${label}: ${errorText(part.error)}`;
  const state = part.up === false ? "DOWN" : part.pending ? "up (1 failed check)" : "up";
  const details = [
    state,
    part.ms != null && `${part.ms} ms`,
    part.uptime24h != null && `${part.uptime24h}% (24h)`,
    part.stale && "stale",
  ].filter(Boolean);
  const line = `${label}: ${details.join(" · ")}`;
  return part.up === false && part.msg ? `${line}\n  ${cut(part.msg, 200)}` : line;
};

export const formatProject = (project, nowMs = Date.now()) => {
  const { server, disk } = project;
  let serverLine;
  if (!server) serverLine = null;
  else if (server.error) serverLine = `Server: ${errorText(server.error)}`;
  else {
    serverLine = `Server: ${server.status ?? "state unknown"}`;
    if (server.status === "running") {
      serverLine += ` · CPU ${server.cpu ?? "?"}% · RAM ${server.ram ?? "?"}% (${server.ramUsedGb}/${server.ramTotalGb} GB)`;
    }
    if (server.stale) serverLine += " · stale";
  }
  let diskLine = null;
  if (disk?.error) diskLine = `Disk: ${errorText(disk.error)}`;
  else if (disk) {
    const free = disk.freeGb != null && disk.totalGb != null ? ` · ${disk.freeGb} of ${disk.totalGb} GB free` : "";
    diskLine = `Disk: ${disk.usedPercent}% used${free}${disk.stale ? " · stale" : ""}`;
  }
  const reasons = reasonsOf(project);

  return [
    `${ICONS[project.health] ?? "⚪"} ${project.name}`,
    serverLine,
    partLine("Website", project.web),
    partLine("API", project.api),
    partLine("Worker", project.worker),
    partLine("Ping", project.serverPing),
    diskLine,
    reasons.length ? `\nProblems: ${reasons.join(", ")}` : null,
    `\n${ago(project.updatedAt, nowMs)}`,
  ]
    .filter(Boolean)
    .join("\n");
};

const commandName = (project) => ALIASES[project.key] ?? project.key;

export const formatHelp = (projects) =>
  [
    "/status — every project, with CPU / RAM / disk",
    "/problems — only the projects that need attention",
    ...projects.map((project) => `/${commandName(project)} — ${project.name} in detail`),
    "/help — this list",
  ].join("\n");

/** "/Status@MyBot now" → "status"; null if the text isn't a command. */
export const parseCommand = (text) => {
  if (typeof text !== "string") return null;
  const match = text.trim().match(/^\/([a-z0-9_]+)(?:@\S+)?(?:\s|$)/i);
  return match ? match[1].toLowerCase() : null;
};

const clamp = (text) => cut(text, TELEGRAM_TEXT_LIMIT);

/**
 * The command loop. Dependencies are injectable for tests; the app uses
 * `startTelegramCommands()` below.
 */
export const createBot = ({
  call = callTelegram,
  overview = getOverview,
  chatId = env.monitoring.telegramChatId,
  projects = PROJECTS,
  nowMs = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) => {
  let offset = 0;
  let running = false;
  let failures = 0;

  const byCommand = new Map();
  for (const project of projects) {
    byCommand.set(project.key, project.key);
    byCommand.set(commandName(project), project.key);
  }

  const answer = async (command) => {
    if (command === "help" || command === "start") return formatHelp(projects);
    if (command === "status") return formatStatus(await overview(), nowMs());
    if (command === "problems") return formatProblems(await overview(), nowMs());
    const key = byCommand.get(command);
    if (!key) return `Unknown command /${command}.\n\n${formatHelp(projects)}`;
    const project = (await overview()).find((entry) => entry.key === key);
    return project ? formatProject(project, nowMs()) : `No data for /${command} yet.`;
  };

  /** Answers one message, if it's a command from the configured chat and recent. */
  const handle = async (message) => {
    if (!message || String(message.chat?.id) !== String(chatId)) return;
    if (nowMs() / 1000 - (message.date ?? 0) > MAX_MESSAGE_AGE_SECONDS) return;
    const command = parseCommand(message.text);
    if (!command) return;
    const text = await answer(command);
    await call("sendMessage", { chat_id: chatId, text: clamp(text), disable_web_page_preview: true });
  };

  /** One long poll. The offset moves past every update, even one whose handling fails. */
  const pollOnce = async () => {
    const updates =
      (await call("getUpdates", { offset, timeout: POLL_SECONDS, allowed_updates: ["message"] }, POLL_TIMEOUT_MS)) ??
      [];
    for (const update of updates) {
      offset = Math.max(offset, update.update_id + 1);
      try {
        await handle(update.message);
      } catch (error) {
        console.error(`Telegram command failed: ${error.reason ? describeTelegramError(error) : error.message}`);
      }
    }
  };

  const loop = async () => {
    while (running) {
      try {
        await pollOnce();
        if (failures) console.log("Telegram commands: polling works again.");
        failures = 0;
      } catch (error) {
        if (!running) break;
        failures += 1;
        // Once per failure streak, not every retry.
        if (failures === 1) console.error(`Telegram commands: polling failed: ${describeTelegramError(error)}`);
        const delay = error.retryAfter
          ? error.retryAfter * 1000
          : RETRY_DELAYS_MS[Math.min(failures - 1, RETRY_DELAYS_MS.length - 1)];
        await sleep(delay);
      }
    }
  };

  /** The command menu in Telegram, for the configured chat only. Best-effort. */
  const registerMenu = async () => {
    const commands = [
      { command: "status", description: "Every project, with CPU / RAM / disk" },
      { command: "problems", description: "Only projects that need attention" },
      ...projects.map((project) => ({ command: commandName(project), description: `${project.name} in detail` })),
      { command: "help", description: "All commands" },
    ];
    try {
      await call("setMyCommands", { commands, scope: { type: "chat", chat_id: chatId } });
    } catch (error) {
      console.error(`Telegram commands: menu not set: ${describeTelegramError(error)}`);
    }
  };

  const start = () => {
    if (running) return;
    running = true;
    registerMenu();
    loop();
  };

  const stop = () => {
    running = false;
  };

  return { start, stop, pollOnce, handle };
};

let bot = null;

/** Starts the command loop where the checker runs, when Telegram is configured. */
export const startTelegramCommands = () => {
  if (!monitoringRunsHere("Telegram commands")) return;
  const { telegramBotToken, telegramChatId } = env.monitoring;
  if (!telegramBotToken || !telegramChatId) return;
  bot = createBot();
  bot.start();
  console.log("💬 Telegram commands started.");
};

export const stopTelegramCommands = () => bot?.stop();
