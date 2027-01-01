import type { BrowserPreviewEvidence, BrowserPreviewViewportID, EvidenceChoice } from "../services/browser-preview"
import type { TaskBrowserPreviewRead } from "../services/browser-preview-target-read"
import type { BrowserPreviewNativePage } from "../services/host-transport"
import { t, type LocalizedFeedback } from "../utils/i18n"
import { type ApiAuthority } from "../services/api"
import type { ConversationExperience } from "../store/conversation-session"

export type BrowserPreviewRenderedEvidence = BrowserPreviewEvidence & { viewportID: BrowserPreviewViewportID }
export type BrowserPreviewLatestEvidenceScope = {
  authority: ApiAuthority
  directory: string
  taskID: string
  targetID: string
  choice: EvidenceChoice
}
export type BrowserPreviewLatestEvidenceResult =
  | { scope: BrowserPreviewLatestEvidenceScope; status: "loaded"; evidence: BrowserPreviewRenderedEvidence }
  | { scope: BrowserPreviewLatestEvidenceScope; status: "failed"; message: string | LocalizedFeedback }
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

import type { BrowserDockMode } from "../utils/browser-dock"

export interface BrowserPreviewPanelProps {
  sessionID: () => string | undefined
  /** A Mission needs a real first submission before it can own a live browser. */
  conversationDraft: () => {
    experience: ConversationExperience
    composerDraftKey: string
    model?: string
    variant?: string
  } | undefined
  tabID: string
  initialUrl?: string
  initialMode?: BrowserDockMode
  active: () => boolean
  directory: () => string
  scrollElement: () => HTMLElement | null
  taskID: () => string | undefined
  targetRead?: TaskBrowserPreviewRead
  onPageTitleChange?: (title: string) => void
  onCurrentUrlChange?: (url: string) => void
  onModeChange?: (mode: BrowserDockMode) => void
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
