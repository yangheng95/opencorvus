import { type BrowserPreviewEvidence, type BrowserPreviewViewportID } from "../services/browser-preview"
import type { TaskBrowserPreviewRead } from "../services/browser-preview-target-read"
import type { BrowserPreviewNativePage } from "../services/host-transport"
import { t } from "../utils/i18n"
import { type ApiAuthority } from "../services/api"

export type BrowserPreviewEvidenceImage = {
  directory: string
  taskID: string
  evidenceID: string
  viewportID: BrowserPreviewViewportID
  url: string
  resourceUrl: string
  authority: ApiAuthority
}

type BrowserPreviewEvidenceImageRequest = Omit<BrowserPreviewEvidenceImage, "url" | "resourceUrl">

export type BrowserPreviewEvidenceImageLoadResult =
  | (BrowserPreviewEvidenceImage & { status: "loaded" })
  | (BrowserPreviewEvidenceImageRequest & { status: "failed"; message: string })

export type BrowserPreviewRenderedEvidence = Omit<BrowserPreviewEvidence, "id" | "viewportID"> & {
  id?: string
  viewportID: BrowserPreviewViewportID
}
export type BrowserPreviewLatestEvidenceScope = {
  authority: ApiAuthority
  directory: string
  taskID: string
  targetID: string
  evidenceID: string
  viewportID: BrowserPreviewViewportID
}
export type BrowserPreviewLatestEvidenceResult =
  | (BrowserPreviewLatestEvidenceScope & { status: "loaded"; evidence: BrowserPreviewEvidence })
  | (BrowserPreviewLatestEvidenceScope & { status: "failed"; message: string })
export type BrowserPreviewNativeScope = {
  tabID: string
  mountKey: string
  mountUrl: string
  manualRequestID?: number
}

export type BrowserPreviewAddressFeedback = {
  key: "use_external" | "not_connected" | "invalid" | "navigation_failed" | "external_open_failed"
  diagnostic?: string
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}

export type BrowserPreviewNativeRequestKind = "sync" | "navigation" | "zoom" | "current-page" | "selection" | "release"

export type BrowserPreviewNativeRequestOwner = {
  leaseKey: string
  kind: BrowserPreviewNativeRequestKind
  requestID: number
  navigationOwner: number
}

export type BrowserPreviewNativeLease = {
  key: string
  logicalTargetKey: string
  scope: BrowserPreviewNativeScope
  commandTail: Promise<void>
  readingPage?: boolean
  pendingPageRead?: () => void
  nextRequestID: number
  navigationOwner: number
  activeRequest: Partial<Record<BrowserPreviewNativeRequestKind, number>>
}

export class DetachedBrowserPreviewNativeLeaseError extends Error {
  constructor() {
    super("Browser preview native lease was detached before its queued command started.")
    this.name = "DetachedBrowserPreviewNativeLeaseError"
  }
}

// Manual zoom bounds mirror the WebView2 ZoomFactor range clamped on the Rust
// side. Steps match a browser's Ctrl +/- ladder closely enough for parity.
export const BROWSER_PREVIEW_ZOOM_MIN = 0.25
export const BROWSER_PREVIEW_ZOOM_MAX = 5
export const BROWSER_PREVIEW_ZOOM_STEP = 0.1

export function clampBrowserPreviewZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(BROWSER_PREVIEW_ZOOM_MAX, Math.max(BROWSER_PREVIEW_ZOOM_MIN, value))
}

export interface BrowserPreviewPanelProps {
  sessionID: () => string | undefined
  tabID: string
  initialUrl?: string
  active: () => boolean
  directory: () => string
  scrollElement: () => HTMLElement | null
  taskID: () => string | undefined
  targetRead?: TaskBrowserPreviewRead
  onPageTitleChange?: (title: string) => void
  onCurrentUrlChange?: (url: string) => void
}

export function browserPreviewTabTitle(page: BrowserPreviewNativePage | undefined, url: string): string {
  const documentTitle = page?.title.trim()
  if (documentTitle) return documentTitle
  if (!url) return t("right_dock.tab.new")
  try {
    const parsed = new URL(url)
    return parsed.hostname.replace(/^www\./, "") || t("right_dock.tab.new")
  } catch {
    return t("right_dock.tab.new")
  }
}
