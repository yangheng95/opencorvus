export const DEFAULT_MAX_VISIBLE_LINES = 10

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
