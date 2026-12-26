import { isApiAuthorityCurrent, type ApiAuthority } from "../services/api-state"
import { projectDirectoryKey } from "../utils/project-directory"
import { createStore } from "solid-js/store"

export type ConversationExperience = "chat" | "work"

export type ConversationSessionInfo = {
  id: string
  kind: string
  title?: string | null
  directory?: string | null
  metadata?: Record<string, unknown> | null
  time?: {
    created?: number
    updated?: number
    pinned?: number
    archived?: number
  }
}

export const [conversationSessionStore, setConversationStore] = createStore({
  sessions: [] as ConversationSessionInfo[],
})

const sessionActionOwners = new Map<string, symbol>()

export function beginSessionAction(target: { sessionID: string; directory: string }, authority: ApiAuthority) {
  const key = JSON.stringify([authority.revision, projectDirectoryKey(target.directory), target.sessionID.trim()])
  const owner = Symbol()
  sessionActionOwners.set(key, owner)
  return {
    owns: () => sessionActionOwners.get(key) === owner && isApiAuthorityCurrent(authority),
    finish: () => {
      if (sessionActionOwners.get(key) === owner) sessionActionOwners.delete(key)
    },
  }
}

export function retireConversationSessionProjection(clear = true): void {
  sessionActionOwners.clear()
  if (clear) setConversationStore("sessions", [])
}
