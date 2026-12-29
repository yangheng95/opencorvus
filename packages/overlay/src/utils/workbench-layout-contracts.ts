export const COMPACT_OFFICE_FIND_HEIGHT_PX = 360

export function isCompactOfficeFindHeight(heightPx: number): boolean {
  return Number.isFinite(heightPx) && heightPx > 0 && heightPx < COMPACT_OFFICE_FIND_HEIGHT_PX
}

export function computeOfficeStageRevealScrollTop(input: {
  scrollTop: number
  clientHeight: number
  stageTop: number
  stageBottom: number
  containerTop: number
  containerBottom: number
}): number | null {
  const { scrollTop, clientHeight, stageTop, stageBottom, containerTop, containerBottom } = input
  if (clientHeight <= 0) return null
  const visibleTop = Math.max(stageTop, containerTop)
  const visibleBottom = Math.min(stageBottom, containerBottom)
  const visibleHeight = Math.max(0, visibleBottom - visibleTop)
  const stageHeight = Math.max(0, stageBottom - stageTop)
  if (stageHeight <= 0) return null
  if (visibleHeight >= Math.min(stageHeight, clientHeight * 0.55) && stageTop >= containerTop - 1) {
    return null
  }
  return Math.max(0, Math.round(scrollTop + (stageTop - containerTop)))
}

export const COMPACT_BROWSER_FIT_HEIGHT_PX = 360

export function computeBrowserPreviewFitMode(input: {
  panelHeightPx: number
  hasEvidenceSelection: boolean
  fixedWidthPx: number | null
  stageKind: string
  hasLiveState: boolean
}): { fitMode: boolean; compactChrome: boolean } {
  const activeStage = input.stageKind === "web-iframe" || (input.stageKind === "live" && input.hasLiveState)
  const fitMode = !input.hasEvidenceSelection && input.fixedWidthPx === null && activeStage
  const compactChrome =
    fitMode &&
    Number.isFinite(input.panelHeightPx) &&
    input.panelHeightPx > 0 &&
    input.panelHeightPx < COMPACT_BROWSER_FIT_HEIGHT_PX
  return { fitMode, compactChrome }
}
