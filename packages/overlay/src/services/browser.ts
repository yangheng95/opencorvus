import { apiJson, captureApiAuthority } from "./api"
import { getHostTransport } from "./host-transport-runtime"
import type { StreamHandle } from "./host-transport"

export type BrowserOwnership = {
  sessionId: string
  ownerSessionID: string
  ownership: "agent" | "human"
  freshObservationRequired?: boolean
  mode?: string
  url?: string
  title?: string
}

export type BrowserScreencastFrame = {
  sessionId: string
  tabId: string
  dataBase64: string
  format: "jpeg" | "png"
  width: number
  height: number
  url: string
  title: string
  timestamp: number
}

export async function listBrowserSessions(sessionID?: string): Promise<BrowserOwnership[]> {
  const path = sessionID ? `browser/sessions?sessionID=${encodeURIComponent(sessionID)}` : "browser/sessions"
  const response = await apiJson<{ sessions: BrowserOwnership[] }>(path, { method: "GET" })
  return Array.isArray(response?.sessions) ? response.sessions : []
}

type BrowserTarget = { sessionID: string; browserSessionID: string }

function controlPath(target: BrowserTarget, action: "takeover" | "return" | "stream") {
  return `browser/${encodeURIComponent(target.browserSessionID)}/${action}?sessionID=${encodeURIComponent(target.sessionID)}`
}

export function takeOverBrowser(target: BrowserTarget): Promise<BrowserOwnership> {
  return apiJson<BrowserOwnership>(controlPath(target, "takeover"), {
    method: "POST",
  })
}

export function returnBrowserControl(target: BrowserTarget): Promise<BrowserOwnership> {
  return apiJson<BrowserOwnership>(controlPath(target, "return"), {
    method: "POST",
  })
}

export function openBrowserScreencastStream(
  target: BrowserTarget,
  handlers: {
    onOpen?: () => void
    onFrame: (frame: BrowserScreencastFrame) => void
    onError?: (error: Error) => void
    onClose?: (reason: string) => void
  },
): StreamHandle {
  const authority = captureApiAuthority()
  return getHostTransport().openStream(
    {
      authority,
      path: controlPath(target, "stream"),
      method: "GET",
    },
    {
      onOpen: handlers.onOpen,
      onEvent(raw) {
        try {
          const parsed = JSON.parse(raw) as Partial<BrowserScreencastFrame>
          if (typeof parsed.dataBase64 === "string" && parsed.dataBase64.length > 0) {
            handlers.onFrame({
              sessionId: parsed.sessionId ?? target.browserSessionID,
              tabId: parsed.tabId ?? "",
              dataBase64: parsed.dataBase64,
              format: parsed.format === "png" ? "png" : "jpeg",
              width: typeof parsed.width === "number" ? parsed.width : 0,
              height: typeof parsed.height === "number" ? parsed.height : 0,
              url: typeof parsed.url === "string" ? parsed.url : "",
              title: typeof parsed.title === "string" ? parsed.title : "",
              timestamp: typeof parsed.timestamp === "number" ? parsed.timestamp : Date.now(),
            })
          }
        } catch {
          // Ignore malformed or keepalive SSE frames
        }
      },
      onError: handlers.onError,
      onClose: (reason) => handlers.onClose?.(reason),
    },
  )
}
