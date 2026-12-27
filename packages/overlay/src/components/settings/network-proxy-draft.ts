import type { ApiAuthority } from "../../services/api"
import type { isNetworkProxyDraftDirty } from "../../services/config"
import { projectDirectoryKey } from "../../utils/project-directory"

type ProxyDraft = Parameters<typeof isNetworkProxyDraftDirty>[0]

const MAX_SCOPED_PROXY_DRAFTS = 64

export function proxyDraftKey(authority: ApiAuthority, directory: string, taskID?: string | null) {
  return JSON.stringify([authority.revision, projectDirectoryKey(directory), taskID?.trim() ?? ""])
}

// Preserve unsaved proxy drafts per project/authority scope across both
// Settings tab switches and project switches (aligned with MCP, Browser &
// Desktop, and Channels drafts). Auth/account changes call `clearAll()`.
export function createProxyDraftCache(currentKey: () => string, onDirtyChange?: (dirty: boolean) => void) {
  type Entry = { key: string; draft: ProxyDraft; token: symbol }
  const entries = new Map<string, Entry>()

  function notifyDirty(previousSize: number) {
    const hadAny = previousSize > 0
    const hasAny = entries.size > 0
    if (hadAny !== hasAny) onDirtyChange?.(hasAny)
  }

  function prune() {
    while (entries.size > MAX_SCOPED_PROXY_DRAFTS) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  function clear(token?: symbol) {
    const previousSize = entries.size
    if (token !== undefined) {
      for (const [key, entry] of entries) {
        if (entry.token === token) {
          entries.delete(key)
          break
        }
      }
      notifyDirty(previousSize)
      return
    }
    entries.delete(currentKey())
    notifyDirty(previousSize)
  }

  function clearAll() {
    const previousSize = entries.size
    if (previousSize === 0) return
    entries.clear()
    notifyDirty(previousSize)
  }

  function read() {
    return entries.get(currentKey())
  }

  function write(draft: ProxyDraft) {
    const previousSize = entries.size
    const key = currentKey()
    entries.delete(key)
    entries.set(key, { key, draft, token: Symbol() })
    prune()
    notifyDirty(previousSize)
  }

  return { read, write, clear, clearAll, get size() { return entries.size } }
}
