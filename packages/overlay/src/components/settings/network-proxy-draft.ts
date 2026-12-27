import { createComputed, createRoot } from "solid-js"
import type { ApiAuthority } from "../../services/api"
import type { isNetworkProxyDraftDirty } from "../../services/config"
import { projectDirectoryKey } from "../../utils/project-directory"

type ProxyDraft = Parameters<typeof isNetworkProxyDraftDirty>[0]

export function proxyDraftKey(authority: ApiAuthority, directory: string, taskID?: string | null) {
  return JSON.stringify([authority.revision, projectDirectoryKey(directory), taskID?.trim() ?? ""])
}

// A single in-memory draft can survive settings tab switches. Observe the
// scope even while the panel is unmounted, only for the lifetime of the draft.
export function createProxyDraftCache(currentKey: () => string, onDirtyChange?: (dirty: boolean) => void) {
  let entry: { key: string; draft: ProxyDraft; token: symbol } | undefined
  let dispose: (() => void) | undefined

  function clear(token?: symbol) {
    if (token && token !== entry?.token) return
    const hadEntry = entry !== undefined
    entry = undefined
    dispose?.()
    dispose = undefined
    if (hadEntry) onDirtyChange?.(false)
  }

  function read() {
    if (entry && entry.key !== currentKey()) clear()
    return entry
  }

  function write(draft: ProxyDraft) {
    entry = { key: currentKey(), draft, token: Symbol() }
    onDirtyChange?.(true)
    if (!dispose) createRoot((stop) => {
      dispose = stop
      createComputed(() => { read() })
    })
  }

  return { read, write, clear, get size() { return entry ? 1 : 0 } }
}
