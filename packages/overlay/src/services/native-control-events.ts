import { isWindowsPath, normalizeServerPath } from "../utils/server-path"
import { projectDirectoryKey } from "../utils/project-directory"
import { type ApiAuthority, isApiAuthorityCurrent } from "./api-state"
import { isMissingSessionStream, STREAM_RECONNECT_DELAY_MS, type StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import { scheduleStreamReconnect } from "./stream-reconnect"

type Subscriber = { kind: "browser" | "computer"; refresh: () => void }
type Channel = { listeners: Set<Subscriber>; handle?: StreamHandle; cancelRetry?: () => void; attempts: number }
const channels = new Map<string, Channel>()

/** Only mounted controls need peer invalidations. A single browser list can
 * back the menu and several history cards in the same conversation. */
export function listenNativeControlChanges(
  owner: Readonly<{ authority: ApiAuthority; directory: string; sessionID: string }>,
  subscriber: Subscriber,
) {
  const { authority, sessionID } = owner
  const path = owner.directory.trim()
  if (!path) throw new Error("Native control requires a project directory")
  const directory = normalizeServerPath(path, isWindowsPath(path))
  const key = JSON.stringify([authority.revision, projectDirectoryKey(directory), sessionID])
  const existing = channels.get(key)
  const channel: Channel = existing ?? { listeners: new Set(), attempts: 0 }
  channel.listeners.add(subscriber)
  if (!existing) {
    channels.set(key, channel)
    const current = () => channels.get(key) === channel && isApiAuthorityCurrent(authority)
    const connect = () => {
      if (!current()) return
      channel.handle = getHostTransport().openStream(
        { authority, path: `session/${encodeURIComponent(sessionID)}/native-control-events`, query: { directory } },
        {
          onOpen() {
            if (current()) channel.attempts = 0
          },
          onEvent(data) {
            if (!current()) return
            const changes = JSON.parse(data)
            const refresh = new Set<Subscriber["refresh"]>()
            for (const listener of channel.listeners) {
              if (changes[listener.kind] === true) refresh.add(listener.refresh)
            }
            for (const notify of refresh) notify()
          },
          onClose(_reason, info) {
            if (current() && info?.current !== false) {
              if (isMissingSessionStream(info?.rejection)) {
                channels.delete(key)
                for (const refresh of new Set([...channel.listeners].map((listener) => listener.refresh))) refresh()
                return
              }
              channel.cancelRetry?.()
              channel.cancelRetry = scheduleStreamReconnect({
                authority,
                attempt: channel.attempts++,
                baseDelayMs: STREAM_RECONNECT_DELAY_MS,
                reconnect: connect,
              })
            }
          },
        },
      )
    }
    connect()
  }
  return () => {
    channel.listeners.delete(subscriber)
    if (channel.listeners.size || channels.get(key) !== channel) return
    channels.delete(key)
    channel.cancelRetry?.()
    channel.handle?.close("consumer-dispose")
  }
}
