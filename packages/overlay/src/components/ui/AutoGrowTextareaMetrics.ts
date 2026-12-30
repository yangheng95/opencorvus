export const DEFAULT_MAX_VISIBLE_LINES = 10

/**
 * Compute the available textarea height inside `#solidChatComposer` after
 * subtracting the mount's own vertical padding/border (such as the collapsed
 * bottom-left connection tray clearance), optional memory banner, stack margins,
 * and surrounding composer chrome.
 */
export function composerMountAvailableHeight(opts: {
  mountCapPx: number
  mountPadTop: number
  mountPadBottom: number
  mountBorderTop: number
  mountBorderBottom: number
  bannerHeight: number
  stackMargin: number
  nonTextareaChrome: number
  oneLineMinHeight: number
}): number {
  const mountInset = opts.mountPadTop + opts.mountPadBottom + opts.mountBorderTop + opts.mountBorderBottom
  const available = Math.floor(
    opts.mountCapPx - mountInset - opts.bannerHeight - opts.stackMargin - opts.nonTextareaChrome,
  )
  return Math.max(opts.oneLineMinHeight, available)
}

/**
 * Convert the measured padding-box height to a CSS height after applying the
 * caller's line cap and optional CSS `max-height` bound. Border-box height
 * includes borders; content-box excludes padding. Both use the native field's
 * actual box model.
 */
export function autoGrowHeight(opts: {
  scrollHeight: number
  lineHeight: number
  padTop: number
  padBottom: number
  borderTop: number
  borderBottom: number
  borderBox: boolean
  maxLines: number
  maxHeight?: number
}): number {
  const padding = opts.padTop + opts.padBottom
  const maxHeight = Math.ceil(opts.lineHeight * opts.maxLines + padding)
  const innerHeight = Math.min(opts.scrollHeight, maxHeight)
  const natural = Math.ceil(opts.borderBox ? innerHeight + opts.borderTop + opts.borderBottom : innerHeight - padding)
  if (opts.maxHeight !== undefined && Number.isFinite(opts.maxHeight) && opts.maxHeight > 0) {
    return Math.min(natural, Math.floor(opts.maxHeight))
  }
  return natural
}
