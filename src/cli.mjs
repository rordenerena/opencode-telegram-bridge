#!/usr/bin/env node

import { daemonBaseUrl, loadConfig, validateConfig } from "./config.mjs"
import { createDaemon } from "./daemon.mjs"
import { getChat, getChatMember, getMe, getUpdates } from "./telegram-api.mjs"

function printUsage() {
  console.log(`telegram-bridge

Usage:
  telegram-bridge daemon [configPath]
  telegram-bridge doctor [configPath]
  telegram-bridge discover-chat [configPath]
  telegram-bridge config-path
`)
}

async function runDoctor(configPath) {
  const config = await loadConfig(configPath)
  const problems = validateConfig(config)
  if (problems.length > 0) {
    console.error("Config errors:")
    for (const problem of problems) console.error(`- ${problem}`)
    process.exitCode = 1
    return
  }

  const me = await getMe(config.telegram.botToken)
  const chat = await getChat(config.telegram.botToken, config.telegram.chatId)
  const member = await getChatMember(config.telegram.botToken, config.telegram.chatId, me.id)

  console.log(`Config: ${config.configPath}`)
  console.log(`Daemon URL: ${daemonBaseUrl(config)}`)
  console.log(`Bot: @${me.username} (${me.id})`)
  console.log(`Chat: ${chat.title} [${chat.type}] (${config.telegram.chatId})`)
  console.log(`Topics enabled: ${chat.is_forum ? "yes" : "no"}`)
  console.log(`Allowed Telegram users: ${config.telegram.allowedUserIds.join(", ")}`)
  console.log(`Bot membership: ${member.status}`)
  console.log(`Bot can_manage_topics: ${member.can_manage_topics ? "yes" : "no"}`)
}

async function runDiscoverChat(configPath) {
  const config = await loadConfig(configPath)
  if (!config.telegram.botToken) {
    throw new Error("telegram.botToken is required before running discover-chat")
  }

  const updates = await getUpdates(config.telegram.botToken, 0, 1)
  if (updates.length === 0) {
    console.log("No recent updates. Send a message like /start@your_bot inside the target Telegram group and run this again.")
    return
  }

  const seen = new Map()
  for (const update of updates) {
    const message = update.message
    if (!message?.chat) continue
    const key = `${message.chat.id}:${message.message_thread_id ?? 0}`
    if (!seen.has(key)) {
      seen.set(key, {
        chatId: message.chat.id,
        title: message.chat.title || `${message.chat.first_name || "private"}`,
        type: message.chat.type,
        topicId: message.message_thread_id ?? null,
        senderId: message.from?.id ?? null,
        text: message.text || ""
      })
    }
  }

  console.log("Recent chats seen by the bot:")
  for (const item of seen.values()) {
    console.log(`- chat_id=${item.chatId} type=${item.type} title=${item.title}`)
    if (item.topicId) console.log(`  topic_id=${item.topicId}`)
    if (item.senderId) console.log(`  sender_id=${item.senderId}`)
    if (item.text) console.log(`  last_text=${JSON.stringify(item.text)}`)
  }
}

async function runDaemon(configPath) {
  const daemon = await createDaemon(configPath)
  await daemon.start()

  const shutdown = async () => {
    await daemon.stop()
    process.exit(0)
  }

  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

async function main() {
  const [, , command = "daemon", configPath] = process.argv

  switch (command) {
    case "daemon":
      await runDaemon(configPath)
      return
    case "doctor":
      await runDoctor(configPath)
      return
    case "discover-chat":
      await runDiscoverChat(configPath)
      return
    case "config-path":
      console.log((await loadConfig(configPath)).configPath)
      return
    case "help":
    case "--help":
    case "-h":
      printUsage()
      return
    default:
      printUsage()
      process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
