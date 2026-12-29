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

export function computeScrollContainerRevealTop(input: {
  scrollTop: number
  clientHeight: number
  scrollHeight: number
  targetTop: number
  targetBottom: number
  containerTop: number
  containerBottom: number
  padding?: number
  mode?: "nearest" | "start"
}): number | null {
  const { scrollTop, clientHeight, scrollHeight, targetTop, targetBottom, containerTop, containerBottom } = input
  if (clientHeight <= 0 || scrollHeight <= clientHeight + 0.5) return null
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight)
  const targetHeight = Math.max(0, targetBottom - targetTop)
  const mode = input.mode ?? "nearest"
  const rawPadding = input.padding ?? (mode === "start" ? 20 : 48)
  const padding = Math.max(0, Math.min(rawPadding, Math.floor(clientHeight * 0.25)))
  const targetOffsetInScroll = scrollTop + (targetTop - containerTop)

  if (mode === "start") {
    const desired = Math.max(0, Math.min(maxScrollTop, Math.round(targetOffsetInScroll - padding)))
    return Math.abs(desired - scrollTop) <= 1 ? null : desired
  }

  const comfortablyVisible =
    targetTop >= containerTop + padding - 1 &&
    (targetBottom <= containerBottom - padding + 1 || targetHeight > clientHeight - padding * 2)
  if (comfortablyVisible) return null

  const offsetFromTop =
    targetHeight <= clientHeight - padding * 2
      ? Math.max(padding, Math.round((clientHeight - targetHeight) * 0.35))
      : padding
  const desired = Math.max(0, Math.min(maxScrollTop, Math.round(targetOffsetInScroll - offsetFromTop)))
  return Math.abs(desired - scrollTop) <= 1 ? null : desired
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
