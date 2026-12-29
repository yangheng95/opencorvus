import type {
  BrowserStreamResponse, BrowserOpenData, BrowserOpenResponse, BrowserCloseResponse, BrowserTabsResponse,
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

export type BrowserScreencastFrame = Extract<BrowserStreamResponse, { dataBase64: string }>

export function parseBrowserFrame(raw: string): BrowserScreencastFrame | undefined {
  let frame: Partial<BrowserScreencastFrame>
  try {
    frame = JSON.parse(raw)
  } catch {
    return
  }
  if (typeof frame?.sessionId !== "string" || !frame.sessionId.trim() ||
      typeof frame.tabId !== "string" || !frame.tabId.trim() ||
      typeof frame.dataBase64 !== "string" || !frame.dataBase64.trim() ||
      (frame.mimeType !== "image/jpeg" && frame.mimeType !== "image/png" && frame.mimeType !== "image/webp") ||
      typeof frame.width !== "number" || !Number.isFinite(frame.width) || frame.width <= 0 ||
      typeof frame.height !== "number" || !Number.isFinite(frame.height) || frame.height <= 0 ||
      typeof frame.url !== "string" || typeof frame.title !== "string" || !Number.isFinite(frame.timestamp) ||
      (frame.navigation !== undefined &&
        (typeof frame.navigation !== "number" || !Number.isInteger(frame.navigation) || frame.navigation < 0))) return
  return frame as BrowserScreencastFrame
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

export function openBrowserSession(input: BrowserOpenData["body"], authority?: ApiAuthority, directory?: string, signal?: AbortSignal) {
  return post<BrowserOpenResponse>("browser/sessions/open" + (directory ? "?directory=" + encodeURIComponent(directory) : ""), input, authority, signal)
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
    onReady?: (ownership: BrowserOwnership) => void
    onFrame: (frame: BrowserScreencastFrame) => void
    onError?: (error: Error) => void
    onClose?: (reason: string) => void
  },
): StreamHandle {
  const authority = target.authority ?? captureApiAuthority()
  let ready = false
  return getHostTransport().openStream(
    {
      authority,
      path: controlPath(target, "stream"),
      method: "GET",
    },
    {
      onEvent(raw, parsed) {
        const event = parsed?.event
        if (event === "ready" && !ready) {
          const ownership: BrowserOwnership = JSON.parse(raw)
          if (ownership?.sessionId !== target.browserSessionID || ownership.ownerSessionID !== target.sessionID ||
              (ownership.ownership !== "agent" && ownership.ownership !== "human"))
            throw new TypeError("Invalid browser stream ownership")
          ready = true
          handlers.onReady?.(ownership)
          handlers.onOpen?.()
          return
        }
        if (!ready || event !== "frame") throw new TypeError("Unexpected browser stream event")
        const frame = parseBrowserFrame(raw)
        if (!frame || frame.sessionId !== target.browserSessionID) throw new TypeError("Invalid browser stream frame")
        handlers.onFrame(frame)
      },
      onError: handlers.onError,
      onClose: (reason) => handlers.onClose?.(reason),
    },
  )
}
