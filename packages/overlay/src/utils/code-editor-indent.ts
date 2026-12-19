export interface CodeEditorIndentConfig {
  readonly kind: "spaces" | "tabs"
  readonly size: 2 | 4
}

export const DEFAULT_CODE_EDITOR_INDENT: CodeEditorIndentConfig = {
  kind: "spaces",
  size: 2,
}

export function detectCodeEditorIndent(content: string): CodeEditorIndentConfig {
  if (!content) return DEFAULT_CODE_EDITOR_INDENT
  const lines = content.split(/\r?\n/)
  let tabLines = 0
  let spaceLines = 0
  let twoSpaceSignals = 0
  let fourSpaceSignals = 0
  let previousSpaces = 0
  let inspected = 0

  for (const line of lines) {
    if (inspected >= 250) break
    if (!line.trim()) continue
    inspected += 1

    if (line.startsWith("\t")) {
      tabLines += 1
      previousSpaces = 0
      continue
    }

    const match = line.match(/^( +)(?!\*)/)
    if (!match) {
      previousSpaces = 0
      continue
    }
    const width = match[1]!.length
    if (width < 2) {
      previousSpaces = 0
      continue
    }
    spaceLines += 1
    const delta = Math.abs(width - previousSpaces)
    if (width % 4 === 2 || delta === 2) {
      twoSpaceSignals += 1
    } else if (width % 4 === 0 && (delta === 4 || previousSpaces === 0)) {
      fourSpaceSignals += 1
    }
    previousSpaces = width
  }

  if (tabLines > spaceLines && tabLines > 0) {
    return { kind: "tabs", size: 4 }
  }
  if (fourSpaceSignals > 0 && twoSpaceSignals === 0) {
    return { kind: "spaces", size: 4 }
  }
  if (fourSpaceSignals > twoSpaceSignals * 2) {
    return { kind: "spaces", size: 4 }
  }
  return { kind: "spaces", size: 2 }
}

export function cycleCodeEditorIndent(current: CodeEditorIndentConfig): CodeEditorIndentConfig {
  if (current.kind === "spaces" && current.size === 2) {
    return { kind: "spaces", size: 4 }
  }
  if (current.kind === "spaces" && current.size === 4) {
    return { kind: "tabs", size: 4 }
  }
  return { kind: "spaces", size: 2 }
}

export function codeEditorIndentString(config: CodeEditorIndentConfig): string {
  return config.kind === "tabs" ? "\t" : " ".repeat(config.size)
}
