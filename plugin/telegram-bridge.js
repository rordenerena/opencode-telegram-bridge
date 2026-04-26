const DEFAULT_CONFIG_PATH = `${process.env.HOME || ""}/.config/telegram-bridge/config.json`

function basename(input) {
  const parts = String(input ?? "")
    .split("/")
    .filter(Boolean)
  return parts[parts.length - 1] ?? "project"
}

function normalizeProjectKey(input) {
  return String(input ?? "project")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "project"
}

async function loadBridgeConfig() {
  try {
    const file = await Bun.file(DEFAULT_CONFIG_PATH).text()
    const config = JSON.parse(file)
    const host = config?.daemon?.host || "127.0.0.1"
    const port = Number(config?.daemon?.port || 4317)
    return {
      daemonUrl: `http://${host}:${port}`,
      pollIntervalMs: 2000
    }
  } catch {
    return null
  }
}

async function daemonPost(daemonUrl, path, payload) {
  const response = await fetch(`${daemonUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  })

  if (!response.ok) {
    const body = await response.text().catch(() => "")
    throw new Error(`daemon returned HTTP ${response.status}${body ? `: ${body}` : ""}`)
  }

  return response.json()
}

async function injectInboundMessage(client, sessionID, text) {
  await client.session.prompt({
    path: { id: sessionID },
    body: {
      parts: [{ type: "text", text }]
    }
  })
}

async function seedKnownSessions(client, knownSessionIDs) {
  const result = await client.session.list()
  const sessions = Array.isArray(result?.data) ? result.data : []
  for (const session of sessions) {
    if (session?.id) {
      knownSessionIDs.add(String(session.id))
    }
  }
}

async function log(client, level, message, extra) {
  try {
    await client.app.log({
      body: {
        service: "telegram-bridge",
        level,
        message,
        extra
      }
    })
  } catch {
    // Ignore logging failures.
  }
}

async function getLastAssistantMessage(client, sessionID) {
  const messages = await client.session.messages({
    path: { id: sessionID }
  })

  const items = messages.data || []
  const assistants = items.filter((item) => item.info?.role === "assistant")
  const last = assistants[assistants.length - 1]
  if (!last) return null

  const text = last.parts
    .filter((part) => part.type === "text" && part.ignored !== true)
    .map((part) => part.text)
    .join("")

  if (!text) return null
  return {
    assistantMessageID: last.info.id,
    text
  }
}

export const TelegramBridge = async ({ client, directory, worktree, serverUrl }) => {
  const bridgeConfig = await loadBridgeConfig()
  let warnedUnavailable = false
  const knownSessionIDs = new Set()
  let pollInFlight = false

  if (!bridgeConfig) {
    await log(client, "warn", "telegram-bridge config not found; plugin is idle", {
      configPath: DEFAULT_CONFIG_PATH
    })
    return {}
  }

  const projectDisplayName = basename(worktree || directory)
  const projectKey = normalizeProjectKey(projectDisplayName)

  Promise.resolve()
    .then(() => seedKnownSessions(client, knownSessionIDs))
    .catch((error) =>
      log(client, "warn", "telegram-bridge could not seed sessions on startup", {
        error: String(error?.message || error)
      })
    )

  const interval = setInterval(async () => {
    if (pollInFlight || knownSessionIDs.size === 0) return
    pollInFlight = true

    try {
      const result = await daemonPost(bridgeConfig.daemonUrl, "/v1/inbox/pull", {
        sessionIDs: Array.from(knownSessionIDs)
      })

      const messagesBySession = result.messagesBySession || {}
      for (const [sessionID, messages] of Object.entries(messagesBySession)) {
        const ackIds = []
        for (const message of messages) {
          try {
            await injectInboundMessage(client, sessionID, message.text)
            ackIds.push(message.id)
          } catch (error) {
            await log(client, "warn", "telegram-bridge failed to inject inbound message", {
              projectKey,
              sessionID,
              error: String(error?.message || error)
            })
            break
          }
        }

        if (ackIds.length > 0) {
          await daemonPost(bridgeConfig.daemonUrl, "/v1/inbox/ack", {
            sessionID,
            messageIds: ackIds
          })
        }
      }
    } catch (error) {
      await log(client, "warn", "telegram-bridge inbox poll failed", {
        daemonUrl: bridgeConfig.daemonUrl,
        error: String(error?.message || error)
      })
    } finally {
      pollInFlight = false
    }
  }, bridgeConfig.pollIntervalMs)

  if (typeof interval.unref === "function") {
    interval.unref()
  }

  const refreshSessionsInterval = setInterval(async () => {
    try {
      await seedKnownSessions(client, knownSessionIDs)
    } catch {
      // Ignore periodic refresh errors.
    }
  }, 30000)

  if (typeof refreshSessionsInterval.unref === "function") {
    refreshSessionsInterval.unref()
  }

  return {
    event: async ({ event }) => {
      const sessionID = event.properties?.sessionID
      if (sessionID) {
        knownSessionIDs.add(String(sessionID))
      }

      if (event.type !== "session.idle") return

      try {
        const last = await getLastAssistantMessage(client, sessionID)
        if (!last) return

        await daemonPost(bridgeConfig.daemonUrl, "/v1/session/response", {
          projectKey,
          projectDisplayName,
          sessionID,
          assistantMessageID: last.assistantMessageID,
          serverUrl: String(serverUrl),
          text: last.text
        })

        warnedUnavailable = false
      } catch (error) {
        const message = String(error?.message || error)
        if (!warnedUnavailable) {
          warnedUnavailable = true
          await log(client, "warn", "telegram-bridge failed to push assistant response", {
            projectKey,
            sessionID,
            daemonUrl: bridgeConfig.daemonUrl,
            error: message
          })
        }
      }
    }
  }
}

export default TelegramBridge
