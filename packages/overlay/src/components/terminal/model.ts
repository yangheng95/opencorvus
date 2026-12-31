import type { Terminal } from "@xterm/xterm"
import { createSignal, type Accessor } from "solid-js"
import type { TerminalTabRuntimeState } from "../../services/pty"

const TERMINAL_FONT_SIZE_STORAGE_KEY = "opencorvus.terminal.fontSize"
export const DEFAULT_TERMINAL_FONT_SIZE = 12.5
export const MIN_TERMINAL_FONT_SIZE = 10
export const MAX_TERMINAL_FONT_SIZE = 20

export const TERMINAL_QUICK_COMMANDS: readonly { id: string; labelKey: string; command: string }[] = [
  { id: "git-status", labelKey: "terminal.quick.git_status", command: "git status -sb" },
  { id: "git-diff-stat", labelKey: "terminal.quick.git_diff_stat", command: "git diff --stat" },
  { id: "git-log", labelKey: "terminal.quick.git_log", command: "git log -n 10 --oneline" },
]

function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(size * 2) / 2))
}

function readStoredTerminalFontSize(): number {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY) : null
    if (!raw) return DEFAULT_TERMINAL_FONT_SIZE
    return clampTerminalFontSize(Number(raw))
  } catch {
    return DEFAULT_TERMINAL_FONT_SIZE
  }
}

const [sharedTerminalFontSize, setSharedTerminalFontSizeSignal] =
  createSignal<number>(readStoredTerminalFontSize())
export { sharedTerminalFontSize }

export function setSharedTerminalFontSize(size: number): void {
  const clamped = clampTerminalFontSize(size)
  setSharedTerminalFontSizeSignal(clamped)
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, String(clamped))
    }
  } catch {
    // Ignore storage errors in private mode.
  }
}

// A missing or disconnected binding needs the user's explicit recovery action.
export function canRunTerminalCommand(status: TerminalTabRuntimeState["status"] | "idle"): boolean {
  return status === "running" || status === "idle" || status === "exited" || status === "error"
}

export interface ProjectPackageScript {
  name: string
  command: string
}

const PRIORITY_SCRIPT_ORDER = ["dev", "start", "test", "build", "typecheck", "lint", "check", "format"]

export function parsePackageScripts(rawJson: string): {
  runner: "bun" | "pnpm" | "yarn" | "npm"
  scripts: ProjectPackageScript[]
} {
  try {
    const parsed = JSON.parse(rawJson) as { packageManager?: unknown; scripts?: unknown }
    const pm = typeof parsed.packageManager === "string" ? parsed.packageManager.toLowerCase() : ""
    const runner = pm.startsWith("bun")
      ? "bun"
      : pm.startsWith("pnpm")
        ? "pnpm"
        : pm.startsWith("yarn")
          ? "yarn"
          : "npm"
    if (!parsed.scripts || typeof parsed.scripts !== "object" || Array.isArray(parsed.scripts)) {
      return { runner, scripts: [] }
    }
    const list: ProjectPackageScript[] = Object.entries(parsed.scripts as Record<string, unknown>)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0)
      .map(([name, command]) => ({ name, command }))
    list.sort((left, right) => {
      const li = PRIORITY_SCRIPT_ORDER.indexOf(left.name)
      const ri = PRIORITY_SCRIPT_ORDER.indexOf(right.name)
      if (li >= 0 && ri >= 0) return li - ri
      if (li >= 0) return -1
      if (ri >= 0) return 1
      return left.name.localeCompare(right.name)
    })
    return { runner, scripts: list }
  } catch {
    return { runner: "npm", scripts: [] }
  }
}

export interface TerminalPanelProps {
  tabID: string
  active: Accessor<boolean>
  directory: Accessor<string>
  initialProfileID?: string
  existingPtyID?: string
  initialTitle?: string
  initialRelativeDirectory?: string
  renameRequestRevision?: Accessor<number>
  onNewTerminal?: () => void
  onOpenUrl?: (url: string) => void
  onSessionBound?: (info: { ptyID: string; title: string; profileID?: string }) => void
}

export function readRecentTerminalBufferText(term: Terminal | undefined, maxLines = 60): string {
  if (!term) return ""
  const buffer = term.buffer.active
  const end = buffer.length
  let start = Math.max(0, end - maxLines)
  // If the trailing slice begins mid-wrapped line, walk back to its logical start.
  while (start > 0 && buffer.getLine(start)?.isWrapped) start -= 1
  let text = ""
  for (let i = start; i < end; i += 1) {
    const line = buffer.getLine(i)
    if (!line) continue
    const wrappedNext = i + 1 < end && Boolean(buffer.getLine(i + 1)?.isWrapped)
    text += line.translateToString(!wrappedNext)
    if (i + 1 < end && !wrappedNext) text += "\n"
  }
  return text
}

const PROMPT_START_PATTERN = /^(?:PS\s+[^\r\n>]{1,260}>|[A-Za-z]:\\[^\r\n>]{0,260}>)/

function lineFillsRowWidth(
  line: { translateToString: (trimRight?: boolean) => string } | undefined,
  cols: number,
): boolean {
  if (!line || cols <= 1) return false
  return line.translateToString(true).length >= cols - 1
}

export function shouldSendHostClearScreen(input: {
  status: string
  bufferType: "normal" | "alternate"
  profileIcon?: string
}): boolean {
  if (input.status !== "running" || input.bufferType !== "normal") return false
  return input.profileIcon === "powershell" || input.profileIcon === "bash" || input.profileIcon === "terminal"
}

export function clearTerminalPreservingActivePrompt(terminal: Terminal | undefined) {
  if (!terminal) return
  const buf = terminal.buffer.active
  if (buf.type === "alternate") {
    terminal.clear()
    return
  }
  const absCursorY = buf.baseY + buf.cursorY
  const cols = terminal.cols
  const minStartY = Math.max(0, absCursorY - Math.max(1, terminal.rows - 1))
  let startY = absCursorY
  while (startY > minStartY) {
    const currentLine = buf.getLine(startY)
    const prevLine = buf.getLine(startY - 1)
    if (!currentLine || !prevLine) break
    if (!currentLine.isWrapped && PROMPT_START_PATTERN.test(currentLine.translateToString(true))) break
    if (currentLine.isWrapped || lineFillsRowWidth(prevLine, cols)) {
      startY -= 1
      continue
    }
    break
  }
  let endY = absCursorY
  while (endY + 1 < buf.length) {
    const curLine = buf.getLine(endY)
    const nextLine = buf.getLine(endY + 1)
    if (!curLine || !nextLine) break
    const nextTrimmed = nextLine.translateToString(true)
    if (nextTrimmed.length > 0 && (nextLine.isWrapped || lineFillsRowWidth(curLine, cols))) {
      endY += 1
      continue
    }
    break
  }
  if (startY === absCursorY && endY === absCursorY) {
    terminal.clear()
    return
  }
  const preservedRows: string[] = []
  for (let y = startY; y <= endY; y++) {
    preservedRows.push(buf.getLine(y)?.translateToString(y === endY) ?? "")
  }
  const relRow = absCursorY - startY
  const cursorCol = buf.cursorX
  terminal.clear()
  const redraw = preservedRows.map((row, idx) => `\x1b[${idx + 1};1H${row}`).join("")
  terminal.write(`\x1b[2J${redraw}\x1b[${relRow + 1};${cursorCol + 1}H`)
}

export interface TerminalPaneProps extends TerminalPanelProps {
  paneIndex: 0 | 1
  toolbar: HTMLDivElement
  split: boolean
  focused: boolean
  onFocusPane: () => void
  claimSplitFocus?: () => boolean
  panelContainsFocus?: () => boolean
  toggleSplit: () => void
  onSearchOpenChange?: (open: boolean) => void
}
