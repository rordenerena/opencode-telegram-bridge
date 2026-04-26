import fs from "node:fs/promises"
import { ensureParentDir } from "./config.mjs"

export const EMPTY_STATE = {
  version: 1,
  lastUpdateId: 0,
  topicsByProject: {},
  sessions: {},
  messageToSession: {},
  inboxBySession: {}
}

export async function loadState(statePath) {
  try {
    const raw = await fs.readFile(statePath, "utf8")
    const parsed = JSON.parse(raw)
    return {
      ...EMPTY_STATE,
      ...parsed,
      topicsByProject: parsed.topicsByProject ?? {},
      sessions: parsed.sessions ?? {},
      messageToSession: parsed.messageToSession ?? {},
      inboxBySession: parsed.inboxBySession ?? {}
    }
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return structuredClone(EMPTY_STATE)
    }
    throw error
  }
}

export async function saveState(statePath, state) {
  await ensureParentDir(statePath)
  const tempPath = `${statePath}.tmp`
  await fs.writeFile(tempPath, JSON.stringify(state, null, 2), "utf8")
  await fs.rename(tempPath, statePath)
}
