import { type BrowserPreviewViewportID } from "../services/browser-preview"
import type { BrowserPreviewNativeBounds } from "../services/host-transport"
import { t } from "../utils/i18n"
import { type BrowserPreviewNativeScope, type BrowserPreviewNativeLease } from "./BrowserPreviewPanel.contract"

export function viewportLabel(id: BrowserPreviewViewportID): string {
  const labels: Record<BrowserPreviewViewportID, string> = {
    desktop: t("browser_preview.viewport.desktop"),
    tablet: t("browser_preview.viewport.tablet"),
    mobile: t("browser_preview.viewport.mobile"),
  }
  return labels[id]
}

export function evidenceStatusLabel(status: string): string {
  switch (status) {
    case "passed":
      return t("browser_preview.evidence.passed")
    case "failed":
      return t("browser_preview.evidence.failed")
    default:
      return status
  }
}

export function browserPreviewErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function browserPreviewLogicalTargetKey(input: BrowserPreviewNativeScope): string {
  return `${input.tabID}:${input.mountKey}`
}

export function browserPreviewNativeOwner(lease: BrowserPreviewNativeLease): { surfaceID: string; scopeKey: string } {
  return { surfaceID: lease.scope.tabID, scopeKey: lease.key }
}

export function browserPreviewNativeBoundsKey(bounds: BrowserPreviewNativeBounds): string {
  return `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`
}

export function browserPreviewNativeElementBounds(element: HTMLElement): BrowserPreviewNativeBounds | undefined {
  const rect = element.getBoundingClientRect()
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const x = Math.max(0, rect.left)
  const y = Math.max(0, rect.top)
  const right = Math.min(viewportWidth, rect.right)
  const bottom = Math.min(viewportHeight, rect.bottom)
  const width = right - x
  const height = bottom - y
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined
  }
  return { x, y, width, height }
}
