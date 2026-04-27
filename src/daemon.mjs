import http from "node:http"
import { URL } from "node:url"

import { formatAnchor, loadConfig, normalizeProjectKey, validateConfig } from "./config.mjs"
import { loadState, saveState } from "./state.mjs"
import {
  createForumTopic,
  getChat,
  getChatMember,
  getMe,
  getUpdates,
  sendMessage
} from "./telegram-api.mjs"

function nowIso() {
  return new Date().toISOString()
}

function jsonResponse(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(payload))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ""
    req.setEncoding("utf8")
    req.on("data", (chunk) => {
      data += chunk
      if (data.length > 1024 * 1024) {
        reject(new Error("Request body too large"))
        req.destroy()
      }
    })
    req.on("end", () => resolve(data))
    req.on("error", reject)
  })
}

function parseJsonBody(raw) {
  if (!raw) return {}
  return JSON.parse(raw)
}

function basename(input) {
  const parts = String(input ?? "")
    .split("/")
    .filter(Boolean)
  return parts[parts.length - 1] ?? "project"
}

function chunkExactText(text, maxLen = 4096) {
  if (text.length <= maxLen) return [text]

  const chunks = []
  let index = 0
  while (index < text.length) {
    chunks.push(text.slice(index, index + maxLen))
    index += maxLen
  }
  return chunks
}

function normalizeServerUrl(input) {
  return String(input ?? "").replace(/\/+$/, "")
}

function buildSessionPromptUrl(serverUrl, sessionID) {
  const url = new URL(normalizeServerUrl(serverUrl) || "http://127.0.0.1")
  url.pathname = `/session/${encodeURIComponent(sessionID)}/message`
  url.search = ""
  return url.toString()
}

function isTopicMissingError(error) {
  const message = String(error?.message ?? "").toLowerCase()
  return message.includes("message thread not found") || message.includes("topic")
}

function isReplyTargetMissingError(error) {
  const message = String(error?.message ?? "").toLowerCase()
  return message.includes("message to be replied not found")
}

export class BridgeDaemon {
  constructor(config, state) {
    this.config = config
    this.state = state
    this.server = null
    this.stopRequested = false
    this.persistence = Promise.resolve()
  }

  log(level, message, extra) {
    const levels = ["debug", "info", "warn", "error"]
    const current = levels.indexOf(this.config.daemon.logLevel)
    const incoming = levels.indexOf(level)
    if (incoming < current) return
    const suffix = extra ? ` ${JSON.stringify(extra)}` : ""
    process.stdout.write(`[telegram-bridge] ${level.toUpperCase()} ${message}${suffix}\n`)
  }

  async persistState() {
    this.persistence = this.persistence.then(() => saveState(this.config.daemon.statePath, this.state))
    await this.persistence
  }

  async start() {
    await this.preflight()
    await this.startHttpServer()
    this.startPollingLoop().catch((error) => {
      this.log("error", "Polling loop crashed", { error: error.message })
    })
  }

  async stop() {
    this.stopRequested = true
    if (this.server) {
      await new Promise((resolve, reject) => {
        this.server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }

  async preflight() {
    const problems = validateConfig(this.config)
    if (problems.length > 0) {
      throw new Error(`Invalid config:\n- ${problems.join("\n- ")}`)
    }

    const me = await getMe(this.config.telegram.botToken)
    this.botInfo = me

    const chat = await getChat(this.config.telegram.botToken, this.config.telegram.chatId)
    this.chatInfo = chat

    const membership = await getChatMember(
      this.config.telegram.botToken,
      this.config.telegram.chatId,
      this.botInfo.id
    )
    this.botMembership = membership

    if (!chat.is_forum) {
      throw new Error("Configured Telegram chat does not have topics enabled (is_forum=false)")
    }
    if (!["administrator", "creator"].includes(membership.status)) {
      throw new Error("Bot must be an administrator of the configured Telegram group")
    }
    if (!membership.can_manage_topics && membership.status !== "creator") {
      throw new Error("Bot must have can_manage_topics in the configured Telegram group")
    }

    this.log("info", "Preflight checks passed", {
      bot: this.botInfo.username,
      chat: this.chatInfo.title,
      chatId: this.config.telegram.chatId
    })
  }

  async startHttpServer() {
    this.server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`)

        if (req.method === "GET" && url.pathname === "/health") {
          return jsonResponse(res, 200, {
            ok: true,
            bot: this.botInfo?.username ?? null,
            chatId: this.config.telegram.chatId,
            topics: Object.keys(this.state.topicsByProject).length,
            sessions: Object.keys(this.state.sessions).length
          })
        }

        if (req.method === "POST" && url.pathname === "/v1/session/response") {
          const body = parseJsonBody(await readBody(req))
          const result = await this.handleSessionResponse(body)
          return jsonResponse(res, 200, result)
        }

        if (req.method === "POST" && url.pathname === "/v1/inbox/pull") {
          const body = parseJsonBody(await readBody(req))
          const result = this.pullInbox(body)
          return jsonResponse(res, 200, result)
        }

        if (req.method === "POST" && url.pathname === "/v1/inbox/ack") {
          const body = parseJsonBody(await readBody(req))
          const result = await this.ackInbox(body)
          return jsonResponse(res, 200, result)
        }

        return jsonResponse(res, 404, { ok: false, error: "Not found" })
      } catch (error) {
        this.log("error", "HTTP request failed", { error: error.message })
        return jsonResponse(res, 500, { ok: false, error: error.message })
      }
    })

    await new Promise((resolve, reject) => {
      this.server.once("error", reject)
      this.server.listen(this.config.daemon.port, this.config.daemon.host, resolve)
    })

    this.log("info", "HTTP server listening", {
      host: this.config.daemon.host,
      port: this.config.daemon.port
    })
  }

  validateSessionResponse(body) {
    const required = ["projectKey", "projectDisplayName", "sessionID", "assistantMessageID", "serverUrl", "text"]
    const missing = required.filter((key) => !body[key] && body[key] !== "")
    if (missing.length > 0) {
      throw new Error(`Missing fields: ${missing.join(", ")}`)
    }
  }

  async handleSessionResponse(body) {
    this.validateSessionResponse(body)

    const projectKey = normalizeProjectKey(body.projectKey)
    const sessionID = String(body.sessionID)
    const assistantMessageID = String(body.assistantMessageID)
    const projectDisplayName = String(body.projectDisplayName)
    const text = String(body.text)

    let session = this.state.sessions[sessionID]
    if (!session) {
      session = {
        sessionID,
        projectKey,
        projectDisplayName,
        serverUrl: normalizeServerUrl(body.serverUrl),
        topicId: null,
        anchorMessageId: null,
        lastAssistantMessageId: null,
        createdAt: nowIso(),
        lastSeenAt: nowIso()
      }
      this.state.sessions[sessionID] = session
    }

    session.projectKey = projectKey
    session.projectDisplayName = projectDisplayName
    session.serverUrl = normalizeServerUrl(body.serverUrl)
    session.lastSeenAt = nowIso()

    if (session.lastAssistantMessageId === assistantMessageID) {
      await this.persistState()
      return { ok: true, status: "duplicate", sessionID, assistantMessageID }
    }

    session.topicId = await this.ensureTopic(projectKey, projectDisplayName)
    session.anchorMessageId = await this.ensureDeliveryTarget(session)

    await this.sendExactAssistantResponse(session, text)

    session.lastAssistantMessageId = assistantMessageID
    session.lastSeenAt = nowIso()
    await this.persistState()

    return {
      ok: true,
      status: "forwarded",
      sessionID,
      assistantMessageID,
      topicId: session.topicId,
      anchorMessageId: session.anchorMessageId
    }
  }

  topicNameFor(projectDisplayName) {
    const prefix = this.config.telegram.topicPrefix || ""
    return `${prefix}${projectDisplayName}`.slice(0, 128)
  }

  async ensureTopic(projectKey, projectDisplayName, { force = false } = {}) {
    const existing = this.state.topicsByProject[projectKey]
    if (existing && !force) return existing.topicId

    if (!this.config.telegram.autoCreateTopics) {
      throw new Error(`No topic mapped for project ${projectKey} and autoCreateTopics=false`)
    }

    const topic = await createForumTopic(
      this.config.telegram.botToken,
      this.config.telegram.chatId,
      this.topicNameFor(projectDisplayName)
    )

    this.state.topicsByProject[projectKey] = {
      projectKey,
      projectDisplayName,
      topicId: topic.message_thread_id,
      topicName: topic.name,
      createdAt: nowIso()
    }

    await this.persistState()
    this.log("info", "Created project topic", {
      projectKey,
      topicId: topic.message_thread_id,
      topicName: topic.name
    })
    return topic.message_thread_id
  }

  async ensureAnchor(session, { force = false } = {}) {
    if (session.anchorMessageId && !force) return session.anchorMessageId

    if (force && session.anchorMessageId) {
      delete this.state.messageToSession[String(session.anchorMessageId)]
    }

    const anchorText = formatAnchor(this.config.routing.sessionAnchorTemplate, {
      project: session.projectDisplayName,
      session: session.sessionID.slice(0, 8),
      path: basename(session.serverUrl)
    })

    const anchor = await sendMessage(this.config.telegram.botToken, {
      chat_id: this.config.telegram.chatId,
      message_thread_id: session.topicId,
      text: anchorText,
      disable_notification: true
    })

    session.anchorMessageId = anchor.message_id
    this.state.messageToSession[String(anchor.message_id)] = session.sessionID
    await this.persistState()
    return anchor.message_id
  }

  async ensureDeliveryTarget(session) {
    try {
      return await this.ensureAnchor(session)
    } catch (error) {
      if (!isTopicMissingError(error)) throw error

      this.log("warn", "Topic mapping failed while creating anchor, recreating topic and anchor", {
        projectKey: session.projectKey,
        sessionID: session.sessionID,
        oldTopicId: session.topicId
      })

      session.topicId = await this.ensureTopic(session.projectKey, session.projectDisplayName, { force: true })
      return this.ensureAnchor(session, { force: true })
    }
  }

  async sendMessageForSession(session, text, { disableNotification = false } = {}) {
    try {
      return await sendMessage(this.config.telegram.botToken, {
        chat_id: this.config.telegram.chatId,
        message_thread_id: session.topicId,
        text,
        disable_notification: disableNotification,
        reply_parameters: {
          message_id: session.anchorMessageId
        }
      })
    } catch (error) {
      if (isReplyTargetMissingError(error)) {
        this.log("warn", "Session anchor is stale, recreating anchor", {
          projectKey: session.projectKey,
          sessionID: session.sessionID,
          oldAnchorMessageId: session.anchorMessageId,
          topicId: session.topicId
        })

        session.anchorMessageId = await this.ensureAnchor(session, { force: true })

        return sendMessage(this.config.telegram.botToken, {
          chat_id: this.config.telegram.chatId,
          message_thread_id: session.topicId,
          text,
          disable_notification: disableNotification,
          reply_parameters: {
            message_id: session.anchorMessageId
          }
        })
      }

      if (!isTopicMissingError(error)) throw error

      this.log("warn", "Topic mapping is stale, recreating topic", {
        projectKey: session.projectKey,
        sessionID: session.sessionID,
        oldTopicId: session.topicId
      })

      session.topicId = await this.ensureTopic(session.projectKey, session.projectDisplayName, { force: true })
      session.anchorMessageId = await this.ensureAnchor(session, { force: true })

      return sendMessage(this.config.telegram.botToken, {
        chat_id: this.config.telegram.chatId,
        message_thread_id: session.topicId,
        text,
        disable_notification: disableNotification,
        reply_parameters: {
          message_id: session.anchorMessageId
        }
      })
    }
  }

  async sendExactAssistantResponse(session, text) {
    const chunks = chunkExactText(text)
    for (const chunk of chunks) {
      const message = await this.sendMessageForSession(session, chunk)
      this.state.messageToSession[String(message.message_id)] = session.sessionID
    }
  }

  sessionsForTopic(topicId) {
    const cutoff = Date.now() - this.config.routing.activeSessionWindowMinutes * 60 * 1000
    return Object.values(this.state.sessions).filter((session) => {
      if (session.topicId !== topicId) return false
      return new Date(session.lastSeenAt).getTime() >= cutoff
    })
  }

  async startPollingLoop() {
    this.log("info", "Polling Telegram updates")
    while (!this.stopRequested) {
      try {
        const offset = (this.state.lastUpdateId || 0) + 1
        const updates = await getUpdates(
          this.config.telegram.botToken,
          offset,
          this.config.daemon.pollingTimeoutSeconds
        )

        for (const update of updates) {
          this.state.lastUpdateId = update.update_id
          await this.handleUpdate(update)
          await this.persistState()
        }
      } catch (error) {
        this.log("error", "Polling failed", { error: error.message })
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
  }

  async handleUpdate(update) {
    const updateType = update.message
      ? "message"
      : update.edited_message
        ? "edited_message"
        : update.channel_post
          ? "channel_post"
          : update.edited_channel_post
            ? "edited_channel_post"
            : "unknown"
    const message = update.message ?? update.edited_message ?? update.channel_post ?? update.edited_channel_post
    if (!message || !message.chat) return
    if (String(message.chat.id) !== String(this.config.telegram.chatId)) {
      this.log("warn", "Ignoring Telegram update from unexpected chat", {
        updateType,
        receivedChatId: message.chat.id,
        configuredChatId: this.config.telegram.chatId,
        topicId: message.message_thread_id ?? null,
        messageId: message.message_id
      })
      return
    }
    if (
      Array.isArray(this.config.telegram.allowedUserIds) &&
      this.config.telegram.allowedUserIds.length > 0 &&
      !this.config.telegram.allowedUserIds.includes(String(message.from?.id ?? ""))
    ) {
      this.log("warn", "Ignoring Telegram update from unexpected user", {
        updateType,
        receivedUserId: message.from?.id ?? null,
        allowedUserIds: this.config.telegram.allowedUserIds,
        topicId: message.message_thread_id ?? null,
        messageId: message.message_id
      })
      return
    }
    if (!message.text) return

    const replyTo = message.reply_to_message?.message_id
    let sessionID = replyTo ? this.state.messageToSession[String(replyTo)] : null

    if (replyTo && !sessionID) {
      this.log("warn", "Telegram reply does not match any known session message", {
        updateType,
        topicId: message.message_thread_id ?? null,
        replyTo,
        messageId: message.message_id
      })
      await this.sendUnknownReplyNotice(message.message_thread_id)
      return
    }

    if (!sessionID && this.config.routing.acceptBareMessagesWhenSingleSession && message.message_thread_id) {
      const candidates = this.sessionsForTopic(message.message_thread_id)
      if (candidates.length === 1) {
        sessionID = candidates[0].sessionID
      } else if (candidates.length > 1 && this.config.routing.requireReplyWhenMultipleSessions) {
        this.log("info", "Telegram topic message is ambiguous across multiple active sessions", {
          updateType,
          topicId: message.message_thread_id,
          candidateSessionIDs: candidates.map((candidate) => candidate.sessionID),
          messageId: message.message_id
        })
        await this.sendDisambiguationNotice(message.message_thread_id)
        return
      } else if (candidates.length === 0) {
        this.log("info", "Telegram topic message has no active OpenCode sessions", {
          updateType,
          topicId: message.message_thread_id,
          messageId: message.message_id
        })
        await this.sendNoActiveSessionNotice(message.message_thread_id)
        return
      }
    }

    if (!sessionID) return

    const session = this.state.sessions[sessionID]
    if (!session) return
    session.lastSeenAt = nowIso()

    try {
      await this.injectInboundMessageToOpenCode(session, message.text)
      this.log("info", "Injected Telegram reply into OpenCode session", {
        sessionID,
        topicId: session.topicId,
        mode: "direct"
      })
      return
    } catch (error) {
      this.log("warn", "Direct OpenCode injection failed, queueing for plugin pickup", {
        sessionID,
        topicId: session.topicId,
        serverUrl: session.serverUrl,
        error: error.message
      })
    }

    this.enqueueInboundMessage(sessionID, message.text)
    this.log("info", "Queued Telegram reply for OpenCode session", {
      sessionID,
      topicId: session.topicId,
      mode: "queued"
    })
  }

  async sendDisambiguationNotice(topicId) {
    await sendMessage(this.config.telegram.botToken, {
      chat_id: this.config.telegram.chatId,
      message_thread_id: topicId,
      text: "Hay varias sesiones activas en este proyecto. Responde con reply al mensaje de la sesion que quieras continuar.",
      disable_notification: true
    })
  }

  async sendNoActiveSessionNotice(topicId) {
    await sendMessage(this.config.telegram.botToken, {
      chat_id: this.config.telegram.chatId,
      message_thread_id: topicId,
      text: "No veo ninguna sesion activa asociada a este topic ahora mismo. Abre o reactiva una sesion de OpenCode para este proyecto y vuelve a escribir aqui.",
      disable_notification: true
    })
  }

  async sendUnknownReplyNotice(topicId) {
    if (!topicId) return
    await sendMessage(this.config.telegram.botToken, {
      chat_id: this.config.telegram.chatId,
      message_thread_id: topicId,
      text: "Ese reply no apunta a una sesion conocida del bridge. Responde al mensaje ancla o a una respuesta del bot de la sesion que quieras continuar.",
      disable_notification: true
    })
  }

  async injectInboundMessageToOpenCode(session, text) {
    if (!session?.serverUrl) {
      throw new Error("Session has no serverUrl")
    }

    const response = await fetch(buildSessionPromptUrl(session.serverUrl, session.sessionID), {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        parts: [{ type: "text", text }]
      }),
      signal: AbortSignal.timeout(5000)
    })

    if (!response.ok) {
      const body = await response.text().catch(() => "")
      throw new Error(`OpenCode session prompt failed with HTTP ${response.status}${body ? `: ${body}` : ""}`)
    }

    return response.json().catch(() => null)
  }

  enqueueInboundMessage(sessionID, text) {
    const queue = this.state.inboxBySession[sessionID] ?? []
    queue.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      text,
      createdAt: nowIso()
    })
    this.state.inboxBySession[sessionID] = queue
  }

  pullInbox(body) {
    const sessionIDs = Array.isArray(body?.sessionIDs) ? body.sessionIDs.map(String) : []
    const messagesBySession = {}

    for (const sessionID of sessionIDs) {
      const queue = this.state.inboxBySession[sessionID] ?? []
      if (queue.length > 0) {
        messagesBySession[sessionID] = queue
      }
    }

    return { ok: true, messagesBySession }
  }

  async ackInbox(body) {
    const sessionID = String(body?.sessionID ?? "")
    const messageIds = Array.isArray(body?.messageIds) ? body.messageIds.map(String) : []
    if (!sessionID) {
      throw new Error("sessionID is required")
    }

    const queue = this.state.inboxBySession[sessionID] ?? []
    this.state.inboxBySession[sessionID] = queue.filter((item) => !messageIds.includes(String(item.id)))
    await this.persistState()
    return { ok: true, remaining: this.state.inboxBySession[sessionID].length }
  }
}

export async function createDaemon(configPath) {
  const config = await loadConfig(configPath)
  const state = await loadState(config.daemon.statePath)
  return new BridgeDaemon(config, state)
}
