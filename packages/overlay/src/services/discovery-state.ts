import { createSignal, type Accessor } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api-state"
import { activeProjectDirectory } from "./project-directory"
import { settingsStore } from "../store/settings"

export function discoveryScope(options?: { directory?: string; authority?: ApiAuthority }) {
  const authority = options?.authority ?? captureApiAuthority()
  const directory = (options?.directory ?? activeProjectDirectory()).trim()
  const directoryEpoch = settingsStore.directoryEpoch
  const owns = () => isApiAuthorityCurrent(authority) && directoryEpoch === settingsStore.directoryEpoch &&
    activeProjectDirectory().trim() === directory
  return { authority, directory, directoryEpoch, owns }
}

/** Only the active connection and directory can see or update this projection. */
export function discoverySignal<T>(initial: T) {
  const [entry, setEntry] = createSignal<{ owns: () => boolean; value: T }>()
  const read = () => {
    const current = entry()
    return current?.owns() ? current.value : initial
  }
  const write = (next: T | ((value: T) => T)) => {
    const value = typeof next === "function" ? (next as (value: T) => T)(read()) : next
    setEntry({ owns: discoveryScope().owns, value })
  }
  return [read, write] as const
}

type DiscoveryItem = { fingerprint: string; dismissed: boolean }
type Snapshot = {
  authorityRevision: number
  directory: string
  report: { items: DiscoveryItem[] }
}

/** Roll back only records still owned by this optimistic update. A newer scan wins. */
export async function updateDismissal<S extends Snapshot>(input: {
  read: Accessor<S | null>
  publish: (snapshot: S) => void
  authorityRevision: number
  directory: string
  fingerprints: string[]
  restore?: boolean
  owns: () => boolean
  submit: () => Promise<unknown>
}) {
  if (!input.owns()) return false
  const matches = (s: S | null): s is S =>
    !!s && s.authorityRevision === input.authorityRevision && s.directory === input.directory
  const previous = input.read()
  const originals = new Map<DiscoveryItem, DiscoveryItem>()
  if (matches(previous)) {
    const targets = new Set(input.fingerprints)
    const items = previous.report.items.map(item => {
      if (!targets.has(item.fingerprint)) return item
      const optimistic = { ...item, dismissed: !input.restore }
      originals.set(optimistic, item)
      return optimistic
    })
    input.publish({ ...previous, report: { ...previous.report, items } })
  }
  try {
    await input.submit()
    return input.owns()
  } catch (cause) {
    const current = input.read()
    if (input.owns() && matches(current) && current.report.items.some(item => originals.has(item))) {
      const items = current.report.items.map(item => originals.get(item) ?? item)
      input.publish({ ...current, report: { ...current.report, items } })
    }
    throw cause
  }
}
