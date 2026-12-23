import {
  ComputerUseError,
  type ComputerUseConfig,
  type DiscoveredWindow,
  type WindowBounds,
  type WindowId,
} from "./protocol"
import { frontmostCandidates } from "./window-order"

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

const SELF_APP_PATTERNS = [/opencorvus/i]

function normalizeAppIdentifier(value: string): string {
  return value.trim().toLowerCase().replace(/\.(?:exe|app)$/i, "")
}

function matchesAppRule(haystack: string, rule: string): boolean {
  const rawToken = rule.trim().toLowerCase()
  if (!rawToken) return false
  if (haystack.includes(rawToken)) return true
  const strippedToken = normalizeAppIdentifier(rawToken)
  if (!strippedToken) return false
  return normalizeAppIdentifier(haystack).includes(strippedToken)
}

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
    if (haystacks.some((h) => matchesAppRule(h, token))) {
      return {
        allowed: false,
        code: "COMPUTER_SENSITIVE_APP_DENIED",
        reason: `Target application (${input.appName || input.title}) is blocked by computer.app_denylist rule ${JSON.stringify(denied)}.`,
      }
    }
  }

  if (config.app_allowlist.length > 0) {
    if (!normalizedApp) {
      return {
        allowed: false,
        code: "COMPUTER_SENSITIVE_APP_DENIED",
        reason: "Target window has no identifiable application name and cannot satisfy computer.app_allowlist.",
      }
    }
    const baseApp = normalizedApp.split(/[\\/]/).at(-1) ?? normalizedApp
    const strippedApp = normalizeAppIdentifier(baseApp)
    const allowed = config.app_allowlist.some((entry) => {
      const token = entry.trim().toLowerCase()
      if (!token) return false
      const baseToken = token.split(/[\\/]/).at(-1) ?? token
      const strippedToken = normalizeAppIdentifier(baseToken)
      return (
        baseApp === baseToken ||
        baseApp.includes(baseToken) ||
        (strippedToken.length > 0 && (strippedApp === strippedToken || strippedApp.includes(strippedToken)))
      )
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

export function assertDesktopForegroundAllowed(
  windows: readonly DiscoveredWindow[],
  config: ComputerUseConfig,
  selfPids?: ReadonlySet<number>,
): void {
  const visible = windows.filter((w) => w.is_on_screen && !w.minimized)
  if (visible.length === 0) {
    throw new ComputerUseError(
      "COMPUTER_SENSITIVE_APP_DENIED",
      "Refused desktop keyboard input because no visible foreground window could be verified.",
    )
  }
  for (const front of frontmostCandidates(visible, (w) => w.z_index)) {
    assertWindowAllowed({ pid: front.pid, appName: front.app_name, title: front.title }, config, selfPids)
  }
}

export function assertDesktopCaptureAllowed(
  windows: readonly DiscoveredWindow[],
  config: ComputerUseConfig,
  selfPids?: ReadonlySet<number>,
): void {
  const visible = windows.filter((w) => w.is_on_screen && !w.minimized)
  for (const win of visible) {
    const normalizedApp = win.app_name.trim().toLowerCase()
    const normalizedTitle = win.title.trim().toLowerCase()
    const haystacks = [normalizedApp, normalizedTitle].filter(Boolean)
    for (const denied of config.app_denylist) {
      const token = denied.trim().toLowerCase()
      if (!token) continue
      if (haystacks.some((h) => matchesAppRule(h, token))) {
        throw new ComputerUseError(
          "COMPUTER_SENSITIVE_APP_DENIED",
          `Refused desktop capture while sensitive application (${win.app_name || win.title}) is visible on screen (blocked by computer.app_denylist rule ${JSON.stringify(denied)}).`,
          { pid: win.pid, app_name: win.app_name, title: win.title },
        )
      }
    }
  }
  for (const front of frontmostCandidates(visible, (w) => w.z_index)) {
    if (isSelfControlWindow({ pid: front.pid, appName: front.app_name, title: front.title, selfPids })) {
      throw new ComputerUseError(
        "COMPUTER_SELF_CONTROL_FORBIDDEN",
        `Refused desktop capture while OpenCorvus window (${front.app_name || front.title || front.pid}) is frontmost.`,
        { pid: front.pid, app_name: front.app_name, title: front.title },
      )
    }
  }
}

export function assertDesktopPointAllowed(
  point: { x: number; y: number },
  windows: readonly DiscoveredWindow[],
  config: ComputerUseConfig,
  selfPids?: ReadonlySet<number>,
): void {
  const hits = windows.filter(
    (w) =>
      w.is_on_screen && !w.minimized &&
      point.x >= w.bounds.x &&
      point.x < w.bounds.x + w.bounds.width &&
      point.y >= w.bounds.y &&
      point.y < w.bounds.y + w.bounds.height,
  )
  for (const hit of frontmostCandidates(hits, (w) => w.z_index)) {
    assertWindowAllowed({ pid: hit.pid, appName: hit.app_name, title: hit.title }, config, selfPids)
  }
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
  state: "clear" | "partial" | "occluded" | "unknown"
  covered_ratio: number | null
  covering_windows: Array<{ window_id: WindowId; pid?: number; app_name: string; title: string; z_index: number | string }>
}

export function computeWindowOcclusion(
  target: DiscoveredWindow | undefined,
  allWindows: readonly DiscoveredWindow[],
): WindowOcclusionReport {
  if (!target) return { state: "unknown", covered_ratio: null, covering_windows: [] }
  if (target.minimized || !target.is_on_screen) {
    return { state: "occluded", covered_ratio: 1, covering_windows: [] }
  }
  const targetArea = target.bounds.width * target.bounds.height
  if (targetArea <= 0) return { state: "unknown", covered_ratio: null, covering_windows: [] }
  let uncertain = false
  const covering: WindowOcclusionReport["covering_windows"] = []
  const rectangles: ClippedArea[] = []

  for (const candidate of allWindows) {
    if (candidate.pid === target.pid && candidate.window_id === target.window_id) continue
    if (candidate.minimized || !candidate.is_on_screen) continue
    const overlap = intersection(target.bounds, candidate.bounds)
    if (!overlap) continue
    if (candidate.z_index === null || target.z_index === null || BigInt(candidate.z_index) === BigInt(target.z_index)) {
      uncertain = true
      continue
    }
    if (BigInt(candidate.z_index) < BigInt(target.z_index)) continue
    rectangles.push(overlap)
    covering.push({
      window_id: candidate.window_id,
      pid: candidate.pid,
      app_name: candidate.app_name,
      title: candidate.title,
      z_index: candidate.z_index,
    })
  }

  if (uncertain) return { state: "unknown", covered_ratio: null, covering_windows: covering }
  const ratio = Math.min(1, Number((coveredArea(rectangles) / targetArea).toFixed(3)))
  const state: WindowOcclusionReport["state"] = ratio >= 0.85 ? "occluded" : ratio > 0.05 ? "partial" : "clear"
  return { state, covered_ratio: ratio, covering_windows: covering }
}

export function wrapUntrustedDesktopContent(input: {
  appName: string
  pid?: number
  windowId?: WindowId
  kind: string
  body: string
}): string {
  const safeApp = input.appName.replace(/["<>]/g, "")
  const safeKind = input.kind.replace(/["<>]/g, "")
  const safeBody = input.body.replace(/<(\/?untrusted_desktop_data\b)/gi, "&lt;$1")
  const attrs = [
    `app="${safeApp}"`,
    ...(typeof input.pid === "number" ? [`pid="${input.pid}"`] : []),
    ...(typeof input.windowId === "string" ? [`window_id="${input.windowId}"`] : []),
    `kind="${safeKind}"`,
  ].join(" ")
  return [`<untrusted_desktop_data ${attrs}>`, safeBody, "</untrusted_desktop_data>"].join("\n")
}
