const TELEGRAM_API = "https://api.telegram.org"

async function telegramRequest(token, method, payload = {}) {
  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  })

  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.ok) {
    const description = data.description || `HTTP ${response.status}`
    const error = new Error(`Telegram ${method} failed: ${description}`)
    error.response = data
    throw error
  }
  return data.result
}

export async function getMe(token) {
  return telegramRequest(token, "getMe")
}

export async function getChat(token, chatId) {
  return telegramRequest(token, "getChat", { chat_id: chatId })
}

export async function getChatMember(token, chatId, userId) {
  return telegramRequest(token, "getChatMember", { chat_id: chatId, user_id: userId })
}

export async function getUpdates(token, offset, timeoutSeconds) {
  return telegramRequest(token, "getUpdates", {
    offset,
    timeout: timeoutSeconds,
    allowed_updates: ["message"]
  })
}

export async function createForumTopic(token, chatId, name) {
  return telegramRequest(token, "createForumTopic", {
    chat_id: chatId,
    name
  })
}

export async function sendMessage(token, payload) {
  return telegramRequest(token, "sendMessage", payload)
}
