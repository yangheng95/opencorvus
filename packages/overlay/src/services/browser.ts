import type {
  BrowserOpenData, BrowserOpenResponse, BrowserCloseResponse, BrowserTabsResponse,
  BrowserNewTabData, BrowserNewTabResponse, BrowserAttachTabData, BrowserAttachTabResponse,
  BrowserSelectTabResponse, BrowserCloseTabResponse,
  BrowserInputData, BrowserInputResponse, BrowserViewportData, BrowserViewportResponse,
  BrowserScreenshotData, BrowserScreenshotResponse, BrowserTakeoverResponse,
  BrowserDevtoolsResponse, BrowserDevtoolsClearData, BrowserDevtoolsClearResponse,
  BrowserEvalData, BrowserEvalResponse, BrowserInspectData, BrowserInspectResponse,
} from "@opencorvus-ai/sdk"
import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import { getHostTransport } from "./host-transport-runtime"
import type { StreamHandle } from "./host-transport"

export type BrowserOwnership = BrowserTakeoverResponse
export type BrowserTabs = BrowserTabsResponse
export type BrowserOperatorInputAction = BrowserInputData["body"]["action"]
export type BrowserScreenshot = BrowserScreenshotResponse
export type BrowserDevToolsSnapshot = BrowserDevtoolsResponse
export type BrowserConsoleEntry = BrowserDevToolsSnapshot["console"][number]
export type BrowserNetworkEntry = BrowserDevToolsSnapshot["network"][number]
export type BrowserPerfMetrics = BrowserDevToolsSnapshot["perf"]
export type BrowserInspectedElement = NonNullable<BrowserInspectResponse["element"]>
export type BrowserInspectInput = NonNullable<BrowserInspectData["body"]>
export type BrowserEvalResult = BrowserEvalResponse

export type BrowserScreencastFrame = {
  sessionId: string
  tabId: string
  dataBase64: string
  format: "jpeg" | "png" | "webp"
  width: number
  height: number
  url: string
  title: string
  timestamp: number
}

export async function listBrowserSessions(sessionID?: string, authority?: ApiAuthority, directory?: string): Promise<BrowserOwnership[]> {
  const query = new URLSearchParams()
  if (sessionID) query.set("sessionID", sessionID)
  if (directory) query.set("directory", directory)
  const path = query.size ? `browser/sessions?${query}` : "browser/sessions"
  const response = await apiJson<{ sessions: BrowserOwnership[] }>(path, { method: "GET", authority })
  return Array.isArray(response?.sessions) ? response.sessions : []
}

export type BrowserTarget = { sessionID: string; browserSessionID: string; authority?: ApiAuthority; directory?: string }

function post<T>(path: string, input: object, authority?: ApiAuthority, signal?: AbortSignal) {
  return apiJson<T>(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), authority,
    timeoutMilliseconds: null, signal,
  })
}

export function openBrowserSession(input: BrowserOpenData["body"], authority?: ApiAuthority, directory?: string) {
  return post<BrowserOpenResponse>("browser/sessions/open" + (directory ? "?directory=" + encodeURIComponent(directory) : ""), input, authority)
}

export function closeBrowserSession(target: BrowserTarget) {
  return apiJson<BrowserCloseResponse>(controlPath(target, "close"), { method: "POST", authority: target.authority })
}

export function listBrowserTabs(target: BrowserTarget) {
  return apiJson<BrowserTabsResponse>(controlPath(target, "tabs"), { method: "GET", authority: target.authority })
}

export function createBrowserTab(target: BrowserTarget, input: BrowserNewTabData["body"] = {}) {
  return post<BrowserNewTabResponse>(controlPath(target, "tabs"), input, target.authority)
}

export function attachBrowserTab(target: BrowserTarget, input: BrowserAttachTabData["body"]) {
  return post<BrowserAttachTabResponse>(controlPath(target, "tabs/attach"), input, target.authority)
}

export function selectBrowserTab(target: BrowserTarget, tabId: string) {
  return apiJson<BrowserSelectTabResponse>(controlPath(target, `tabs/${encodeURIComponent(tabId)}/select`), {
    method: "POST", authority: target.authority,
  })
}

export function closeBrowserTab(target: BrowserTarget, tabId: string) {
  return apiJson<BrowserCloseTabResponse>(controlPath(target, `tabs/${encodeURIComponent(tabId)}`), {
    method: "DELETE", authority: target.authority,
  })
}

export function sendBrowserInput(target: BrowserTarget, action: BrowserOperatorInputAction, tabId?: string) {
  return post<BrowserInputResponse>(controlPath(target, "input"), { tabId, action }, target.authority)
}

export function setBrowserViewport(target: BrowserTarget, input: BrowserViewportData["body"]) {
  return post<BrowserViewportResponse>(controlPath(target, "viewport"), input, target.authority)
}

export function captureBrowserScreenshot(target: BrowserTarget, input: BrowserScreenshotData["body"] = {}) {
  return post<BrowserScreenshotResponse>(controlPath(target, "screenshot"), input, target.authority)
}

export function getBrowserDevTools(target: BrowserTarget, tabId?: string, signal?: AbortSignal) {
  const path = controlPath(target, "devtools") + (tabId ? `&tabId=${encodeURIComponent(tabId)}` : "")
  return apiJson<BrowserDevToolsSnapshot>(path, { method: "GET", authority: target.authority, signal })
}

export function clearBrowserDevTools(target: BrowserTarget, input: BrowserDevtoolsClearData["body"] = {}) {
  return post<BrowserDevtoolsClearResponse>(controlPath(target, "devtools/clear"), input, target.authority)
}

export function evalBrowserExpression(target: BrowserTarget, input: BrowserEvalData["body"]) {
  return post<BrowserEvalResult>(controlPath(target, "eval"), input, target.authority)
}

export function inspectBrowserElement(target: BrowserTarget, input: BrowserInspectInput, signal?: AbortSignal) {
  return post<BrowserInspectResponse>(controlPath(target, "inspect"), input, target.authority, signal)
}

function controlPath(target: BrowserTarget, action: string) {
  const query = new URLSearchParams({ sessionID: target.sessionID })
  if (target.directory) query.set("directory", target.directory)
  return `browser/${encodeURIComponent(target.browserSessionID)}/${action}?${query}`
}

export function takeOverBrowser(target: BrowserTarget): Promise<BrowserOwnership> {
  return apiJson<BrowserOwnership>(controlPath(target, "takeover"), {
    method: "POST", authority: target.authority,
  })
}

export function returnBrowserControl(target: BrowserTarget): Promise<BrowserOwnership> {
  return apiJson<BrowserOwnership>(controlPath(target, "return"), {
    method: "POST", authority: target.authority,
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
  const authority = target.authority ?? captureApiAuthority()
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
          const parsed = JSON.parse(raw) as Partial<BrowserScreencastFrame> & { mimeType?: string }
          const format = parsed.mimeType?.split("/")[1] ?? parsed.format
          if (typeof parsed.dataBase64 === "string" && parsed.dataBase64.length > 0) {
            handlers.onFrame({
              sessionId: parsed.sessionId ?? target.browserSessionID,
              tabId: parsed.tabId ?? "",
              dataBase64: parsed.dataBase64,
              format: format === "png" || format === "webp" ? format : "jpeg",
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
