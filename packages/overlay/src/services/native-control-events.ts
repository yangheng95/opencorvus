import { captureApiAuthority, isApiAuthorityCurrent } from "./api-state"
import { STREAM_RECONNECT_DELAY_MS, type StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"

type Subscriber = { kind: "browser" | "computer"; refresh: () => void }
type Channel = { listeners: Set<Subscriber>; handle?: StreamHandle; retry?: ReturnType<typeof setTimeout> }
const channels = new Map<string, Channel>()

/** Only mounted controls need peer invalidations. A single browser list can
 * back the menu and several history cards in the same conversation. */
export function listenNativeControlChanges(sessionID: string, subscriber: Subscriber) {
  const authority = captureApiAuthority()
  const key = JSON.stringify([authority.revision, sessionID])
  const existing = channels.get(key)
  const channel: Channel = existing ?? { listeners: new Set() }
  channel.listeners.add(subscriber)
  if (!existing) {
    channels.set(key, channel)
    const current = () => channels.get(key) === channel && isApiAuthorityCurrent(authority)
    const connect = () => {
      if (!current()) return
      channel.handle = getHostTransport().openStream(
        { authority, path: `session/${encodeURIComponent(sessionID)}/native-control-events` },
        {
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
              channel.retry = setTimeout(connect, STREAM_RECONNECT_DELAY_MS)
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
    clearTimeout(channel.retry)
    channel.handle?.close("consumer-dispose")
  }
}
