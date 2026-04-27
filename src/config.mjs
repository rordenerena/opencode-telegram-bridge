import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"

export const DEFAULT_CONFIG_PATH = path.join(os.homedir(), ".config", "telegram-bridge", "config.json")

function expandHome(input) {
  if (!input || typeof input !== "string") return input
  if (input === "~") return os.homedir()
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2))
  return input
}

export async function readJson(filePath) {
  const raw = await fs.readFile(filePath, "utf8")
  return JSON.parse(raw)
}

export async function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  const resolvedPath = expandHome(configPath)
  const config = await readJson(resolvedPath)
  const daemon = config.daemon ?? {}
  const telegram = config.telegram ?? {}
  const routing = config.routing ?? {}
  const normalizedAllowedUserIds = [
    ...(Array.isArray(telegram.allowedUserIds) ? telegram.allowedUserIds : []),
    telegram.allowedUserId
  ]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
    .filter((value, index, values) => values.indexOf(value) === index)

  return {
    configPath: resolvedPath,
    daemon: {
      host: daemon.host ?? "127.0.0.1",
      port: Number(daemon.port ?? 4317),
      pollingTimeoutSeconds: Number(daemon.pollingTimeoutSeconds ?? 25),
      statePath: expandHome(daemon.statePath ?? "~/.local/state/telegram-bridge/state.json"),
      logLevel: daemon.logLevel ?? "info"
    },
    telegram: {
      botToken: telegram.botToken ?? "",
      chatId: telegram.chatId ?? "",
      allowedUserId: normalizedAllowedUserIds[0] ?? "",
      allowedUserIds: normalizedAllowedUserIds,
      topicPrefix: telegram.topicPrefix ?? "",
      autoCreateTopics: telegram.autoCreateTopics !== false
    },
    routing: {
      requireReplyWhenMultipleSessions: routing.requireReplyWhenMultipleSessions !== false,
      acceptBareMessagesWhenSingleSession: routing.acceptBareMessagesWhenSingleSession !== false,
      activeSessionWindowMinutes: Number(routing.activeSessionWindowMinutes ?? 720),
      sessionAnchorTemplate:
        routing.sessionAnchorTemplate ?? "Sesion abierta | proyecto: {project} | sesion: {session}"
    }
  }
}

export function daemonBaseUrl(config) {
  return `http://${config.daemon.host}:${config.daemon.port}`
}

export function validateConfig(config) {
  const problems = []

  if (!config.telegram.botToken) problems.push("telegram.botToken is required")
  if (!config.telegram.chatId) problems.push("telegram.chatId is required")
  if (!Array.isArray(config.telegram.allowedUserIds) || config.telegram.allowedUserIds.length === 0) {
    problems.push("telegram.allowedUserId or telegram.allowedUserIds is required")
  }
  if (!Number.isFinite(config.daemon.port) || config.daemon.port <= 0) {
    problems.push("daemon.port must be a positive number")
  }
  if (!Number.isFinite(config.daemon.pollingTimeoutSeconds) || config.daemon.pollingTimeoutSeconds <= 0) {
    problems.push("daemon.pollingTimeoutSeconds must be a positive number")
  }
  if (
    !Number.isFinite(config.routing.activeSessionWindowMinutes) ||
    config.routing.activeSessionWindowMinutes <= 0
  ) {
    problems.push("routing.activeSessionWindowMinutes must be a positive number")
  }

  return problems
}

export async function ensureParentDir(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
}

export function formatAnchor(template, values) {
  return template.replace(/\{(\w+)\}/g, (_match, key) => values[key] ?? "")
}

export function normalizeProjectKey(input) {
  return String(input ?? "project")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "project"
}
