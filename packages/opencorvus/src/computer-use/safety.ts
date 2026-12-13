import {
  ComputerUseError,
  type ComputerUseConfig,
  type DiscoveredWindow,
  type WindowBounds,
} from "./protocol"

const BROWSER_APP_PATTERNS = [
  /\bchrome\b/i,
  /\bmsedge\b/i,
  /\bedge\b/i,
  /\bfirefox\b/i,
  /\bbrave\b/i,
  /\barc\b/i,
  /\bsafari\b/i,
  /\bchromium\b/i,
  /\bvivaldi\b/i,
  /\bopera\b/i,
]

const TERMINAL_APP_PATTERNS = [
  /\bwindowsterminal\b/i,
  /\bwezterm\b/i,
  /\balacritty\b/i,
  /\bkitty\b/i,
  /\biterm\b/i,
  /\bterminal\b/i,
  /\bpwsh\b/i,
  /\bpowershell\b/i,
  /\bcmd\b/i,
]

const SELF_APP_PATTERNS = [/\bopencorvus\b/i]

export function classifyWindowKind(appName: string): "browser" | "terminal" | "desktop" {
  if (BROWSER_APP_PATTERNS.some((pattern) => pattern.test(appName))) return "browser"
  if (TERMINAL_APP_PATTERNS.some((pattern) => pattern.test(appName))) return "terminal"
  return "desktop"
}

export function isSelfControlWindow(input: {
  pid?: number
  appName?: string
  title?: string
  selfPids?: ReadonlySet<number>
}): boolean {
  const selfPids = input.selfPids ?? new Set([process.pid])
  if (typeof input.pid === "number" && selfPids.has(input.pid)) return true
  const app = (input.appName ?? "").trim()
  const title = (input.title ?? "").trim()
  if (app && SELF_APP_PATTERNS.some((pattern) => pattern.test(app))) return true
  if (title && /^opencorvus\b/i.test(title)) return true
  return false
}

export function evaluateWindowPolicy(
  input: { pid?: number; appName?: string; title?: string },
  config: ComputerUseConfig,
  selfPids?: ReadonlySet<number>,
):
  | { allowed: true }
  | { allowed: false; code: "COMPUTER_SELF_CONTROL_FORBIDDEN" | "COMPUTER_SENSITIVE_APP_DENIED"; reason: string } {
  if (isSelfControlWindow({ ...input, selfPids })) {
    return {
      allowed: false,
      code: "COMPUTER_SELF_CONTROL_FORBIDDEN",
      reason: `Refused to control OpenCorvus's own process/window (${input.appName || input.title || input.pid}).`,
    }
  }

  const normalizedApp = (input.appName ?? "").trim().toLowerCase()
  const normalizedTitle = (input.title ?? "").trim().toLowerCase()
  const haystacks = [normalizedApp, normalizedTitle].filter(Boolean)

  for (const denied of config.app_denylist) {
    const token = denied.trim().toLowerCase()
    if (!token) continue
    if (haystacks.some((h) => h.includes(token))) {
      return {
        allowed: false,
        code: "COMPUTER_SENSITIVE_APP_DENIED",
        reason: `Target application (${input.appName || input.title}) is blocked by computer.app_denylist rule ${JSON.stringify(denied)}.`,
      }
    }
  }

  if (config.app_allowlist.length > 0 && normalizedApp) {
    const allowed = config.app_allowlist.some((entry) => {
      const token = entry.trim().toLowerCase()
      return token.length > 0 && (normalizedApp === token || normalizedApp.includes(token))
    })
    if (!allowed) {
      return {
        allowed: false,
        code: "COMPUTER_SENSITIVE_APP_DENIED",
        reason: `Target application ${JSON.stringify(input.appName)} is outside computer.app_allowlist.`,
      }
    }
  }

  return { allowed: true }
}

export function assertWindowAllowed(
  input: { pid?: number; appName?: string; title?: string },
  config: ComputerUseConfig,
  selfPids?: ReadonlySet<number>,
): void {
  const verdict = evaluateWindowPolicy(input, config, selfPids)
  if (!verdict.allowed) {
    throw new ComputerUseError(verdict.code, verdict.reason, {
      pid: input.pid,
      app_name: input.appName,
      title: input.title,
    })
  }
}

export function assertDesktopPointAllowed(
  point: { x: number; y: number },
  windows: readonly DiscoveredWindow[],
  config: ComputerUseConfig,
  selfPids?: ReadonlySet<number>,
): void {
  const visible = windows
    .filter((w) => w.is_on_screen && !w.minimized && w.bounds.width > 0 && w.bounds.height > 0)
    .sort((a, b) => a.z_index - b.z_index)

  const hit = visible.find(
    (w) =>
      point.x >= w.bounds.x &&
      point.x < w.bounds.x + w.bounds.width &&
      point.y >= w.bounds.y &&
      point.y < w.bounds.y + w.bounds.height,
  )
  if (!hit) return
  assertWindowAllowed({ pid: hit.pid, appName: hit.app_name, title: hit.title }, config, selfPids)
}

interface ClippedArea {
  x1: number
  y1: number
  x2: number
  y2: number
}

function intersection(a: WindowBounds, b: WindowBounds): ClippedArea | undefined {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.width, b.x + b.width)
  const y2 = Math.min(a.y + a.height, b.y + b.height)
  if (x2 <= x1 || y2 <= y1) return
  return { x1, y1, x2, y2 }
}

// Between consecutive x edges the same rectangles are present. Merge their
// vertical spans so overlapping windows only contribute each pixel once.
function coveredArea(rectangles: ClippedArea[]): number {
  const edges = [...new Set(rectangles.flatMap(({ x1, x2 }) => [x1, x2]))].sort((a, b) => a - b)
  rectangles.sort((a, b) => a.y1 - b.y1)
  let area = 0
  for (let i = 1; i < edges.length; i++) {
    const left = edges[i - 1]!
    const right = edges[i]!
    let bottom = -Infinity
    for (const rect of rectangles) {
      if (rect.x1 >= right || rect.x2 <= left || rect.y2 <= bottom) continue
      area += (right - left) * (rect.y2 - Math.max(rect.y1, bottom))
      bottom = rect.y2
    }
  }
  return area
}

export interface WindowOcclusionReport {
  state: "clear" | "partial" | "occluded"
  covered_ratio: number
  covering_windows: Array<{ window_id: number; pid: number; app_name: string; title: string; z_index: number }>
}

export function computeWindowOcclusion(
  target: Pick<DiscoveredWindow, "window_id" | "bounds" | "z_index" | "minimized" | "is_on_screen">,
  allWindows: readonly DiscoveredWindow[],
): WindowOcclusionReport {
  if (target.minimized || !target.is_on_screen) {
    return { state: "occluded", covered_ratio: 1, covering_windows: [] }
  }
  const targetArea = Math.max(1, target.bounds.width * target.bounds.height)
  const covering: WindowOcclusionReport["covering_windows"] = []
  const rectangles: ClippedArea[] = []

  for (const candidate of allWindows) {
    if (candidate.window_id === target.window_id) continue
    if (candidate.minimized || !candidate.is_on_screen) continue
    if (candidate.z_index >= target.z_index) continue
    const overlap = intersection(target.bounds, candidate.bounds)
    if (overlap) {
      rectangles.push(overlap)
      covering.push({
        window_id: candidate.window_id,
        pid: candidate.pid,
        app_name: candidate.app_name,
        title: candidate.title,
        z_index: candidate.z_index,
      })
    }
  }

  const ratio = Math.min(1, Number((coveredArea(rectangles) / targetArea).toFixed(3)))
  const state: WindowOcclusionReport["state"] = ratio >= 0.85 ? "occluded" : ratio > 0.05 ? "partial" : "clear"
  return { state, covered_ratio: ratio, covering_windows: covering }
}

export interface AxDiffResult {
  kind: "full" | "diff"
  content: string
  addedLines: number
  removedLines: number
  totalLines: number
}

export function computeAxTreeDiff(
  previous: string | undefined,
  current: string,
  options: { forceFull?: boolean; maxChangeRatio?: number } = {},
): AxDiffResult {
  const currentLines = current.split(/\r?\n/)
  if (options.forceFull || !previous) {
    return { kind: "full", content: current, addedLines: currentLines.length, removedLines: 0, totalLines: currentLines.length }
  }
  if (previous === current) {
    return { kind: "diff", content: "(no accessibility tree changes)", addedLines: 0, removedLines: 0, totalLines: currentLines.length }
  }
  const prevLines = previous.split(/\r?\n/)
  const prevCounts = new Map<string, number>()
  for (const line of prevLines) prevCounts.set(line, (prevCounts.get(line) ?? 0) + 1)
  const currCounts = new Map<string, number>()
  for (const line of currentLines) currCounts.set(line, (currCounts.get(line) ?? 0) + 1)

  const removed: string[] = []
  const added: string[] = []
  const seenPrev = new Map<string, number>()
  for (const line of prevLines) {
    const count = (seenPrev.get(line) ?? 0) + 1
    seenPrev.set(line, count)
    if (count > (currCounts.get(line) ?? 0)) removed.push(`- ${line}`)
  }
  const seenCurr = new Map<string, number>()
  for (const line of currentLines) {
    const count = (seenCurr.get(line) ?? 0) + 1
    seenCurr.set(line, count)
    if (count > (prevCounts.get(line) ?? 0)) added.push(`+ ${line}`)
  }

  const maxLines = Math.max(prevLines.length, currentLines.length, 1)
  if (Math.max(added.length, removed.length) / maxLines > (options.maxChangeRatio ?? 0.6)) {
    return { kind: "full", content: current, addedLines: added.length, removedLines: removed.length, totalLines: currentLines.length }
  }
  return {
    kind: "diff",
    content: [...(removed.length ? ["# Removed", ...removed] : []), ...(added.length ? ["# Added / Updated", ...added] : [])].join("\n"),
    addedLines: added.length,
    removedLines: removed.length,
    totalLines: currentLines.length,
  }
}

export function wrapUntrustedDesktopContent(input: {
  appName: string
  pid?: number
  windowId?: number
  kind: string
  body: string
}): string {
  const safeApp = input.appName.replace(/["<>]/g, "")
  const attrs = [
    `app="${safeApp}"`,
    ...(typeof input.pid === "number" ? [`pid="${input.pid}"`] : []),
    ...(typeof input.windowId === "number" ? [`window_id="${input.windowId}"`] : []),
    `kind="${input.kind}"`,
  ].join(" ")
  return [`<untrusted_desktop_data ${attrs}>`, input.body, "</untrusted_desktop_data>"].join("\n")
}
