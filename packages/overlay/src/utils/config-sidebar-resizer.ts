const CONFIG_SIDEBAR_MIN_WIDTH = 140
const CONFIG_SIDEBAR_MAX_WIDTH = 444
const CONFIG_SIDEBAR_KEYBOARD_STEP = 16
const CONFIG_CONTENT_MIN_WIDTH = 260
const CONFIG_RESIZER_WIDTH = 8
const CONFIG_NARROW_SIDEBAR_FLOOR = 96
const CONFIG_NARROW_CONTENT_RATIO = 0.62

export type ConfigSidebarResizeBounds = {
  min: number
  max: number
  step: number
}

export function configSidebarResizeBounds(scale: number, containerWidth?: number): ConfigSidebarResizeBounds {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Config sidebar resize scale must be a positive finite number: ${scale}`)
  }
  const defaultMin = CONFIG_SIDEBAR_MIN_WIDTH * scale
  const defaultMax = CONFIG_SIDEBAR_MAX_WIDTH * scale
  const step = CONFIG_SIDEBAR_KEYBOARD_STEP * scale
  if (containerWidth !== undefined && Number.isFinite(containerWidth) && containerWidth > 0) {
    const available = Math.max(0, containerWidth - CONFIG_RESIZER_WIDTH * scale)
    const contentReserve = Math.min(CONFIG_CONTENT_MIN_WIDTH * scale, available * CONFIG_NARROW_CONTENT_RATIO)
    const maxForContent = Math.max(0, available - contentReserve)
    const min = Math.min(defaultMin, Math.max(Math.min(CONFIG_NARROW_SIDEBAR_FLOOR, maxForContent), maxForContent * 0.8))
    const max = Math.max(min, Math.min(defaultMax, maxForContent))
    return { min, max, step }
  }
  return {
    min: defaultMin,
    max: defaultMax,
    step,
  }
}

export function clampConfigSidebarWidth(width: number, bounds: ConfigSidebarResizeBounds): number {
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, width)))
}

export function nextConfigSidebarKeyboardWidth(
  width: number,
  key: string,
  bounds: ConfigSidebarResizeBounds,
): number | undefined {
  switch (key) {
    case "ArrowLeft":
      return clampConfigSidebarWidth(width - bounds.step, bounds)
    case "ArrowRight":
      return clampConfigSidebarWidth(width + bounds.step, bounds)
    case "Home":
      return clampConfigSidebarWidth(bounds.min, bounds)
    case "End":
      return clampConfigSidebarWidth(bounds.max, bounds)
  }
  return undefined
}
