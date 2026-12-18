export type DocumentSymbolKind = "heading" | "class" | "interface" | "type" | "function" | "const" | "section"

export interface DocumentSymbol {
  name: string
  kind: DocumentSymbolKind
  line: number
  depth: number
  detail?: string
}

function fileExtension(path: string): string {
  const normalized = path.replace(/\\/g, "/").toLowerCase()
  const dot = normalized.lastIndexOf(".")
  return dot >= 0 ? normalized.slice(dot + 1) : ""
}

function extractMarkdownSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  let inCodeFence = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (/^\s*`{3,}|^\s*~{3,}/.test(line)) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence) continue
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (!match) continue
    const level = match[1]!.length
    const name = match[2]!.trim()
    if (!name) continue
    symbols.push({
      name,
      kind: "heading",
      line: i + 1,
      depth: Math.max(0, level - 1),
      detail: `H${level}`,
    })
  }
  return symbols
}

function extractJsTsSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*")) continue

    const indent = line.length - line.trimStart().length
    const depth = indent >= 2 ? 1 : 0

    let match = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "class", line: i + 1, depth })
      continue
    }

    match = trimmed.match(/^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "interface", line: i + 1, depth })
      continue
    }

    match = trimmed.match(/^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "type", line: i + 1, depth })
      continue
    }

    match = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "function", line: i + 1, depth })
      continue
    }

    match = trimmed.match(
      /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    )
    if (match) {
      symbols.push({ name: match[1]!, kind: "function", line: i + 1, depth })
      continue
    }

    match = trimmed.match(/^export\s+(?:const|let|enum)\s+([A-Za-z_$][\w$]*)/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "const", line: i + 1, depth })
    }
  }
  return symbols
}

function extractPythonSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const match = line.match(/^(\s*)(?:async\s+)?(class|def)\s+([A-Za-z_][\w]*)/)
    if (!match) continue
    const indent = match[1]!.length
    const kw = match[2]!
    symbols.push({
      name: match[3]!,
      kind: kw === "class" ? "class" : "function",
      line: i + 1,
      depth: indent > 0 ? 1 : 0,
    })
  }
  return symbols
}

function extractRustSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    const depth = line.length - trimmed.length >= 2 ? 1 : 0
    const match = trimmed.match(
      /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|impl|mod|type)\s+([A-Za-z_][\w:<>,\s]*?)(?:[({\s;]|$)/,
    )
    if (!match) continue
    const kw = match[1]!
    const rawName = match[2]!.trim().replace(/\s+/g, " ")
    if (!rawName) continue
    const kind: DocumentSymbolKind =
      kw === "fn"
        ? "function"
        : kw === "struct" || kw === "impl"
          ? "class"
          : kw === "trait"
            ? "interface"
            : kw === "enum" || kw === "type"
              ? "type"
              : "section"
    symbols.push({ name: rawName, kind, line: i + 1, depth })
  }
  return symbols
}

function extractGoSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    let match = trimmed.match(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)\s*[(\[]/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "function", line: i + 1, depth: 0 })
      continue
    }
    match = trimmed.match(/^type\s+([A-Za-z_][\w]*)\s+(struct|interface|\S+)/)
    if (match) {
      symbols.push({
        name: match[1]!,
        kind: match[2] === "interface" ? "interface" : match[2] === "struct" ? "class" : "type",
        line: i + 1,
        depth: 0,
      })
    }
  }
  return symbols
}

function extractCssSymbols(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const sectionComment = line.match(/^\/\*\s*──\s*(.+?)\s*(?:──)?\s*\*\/$/)
    if (sectionComment) {
      symbols.push({ name: sectionComment[1]!.trim(), kind: "section", line: i + 1, depth: 0 })
      continue
    }
    const selector = line.match(/^(@(?:container|media|keyframes)\s+[^{]+|\.[A-Za-z_-][\w-]*)\s*\{/)
    if (selector) {
      symbols.push({ name: selector[1]!.trim(), kind: "section", line: i + 1, depth: 0 })
    }
  }
  return symbols
}

function extractJsonTopKeys(lines: readonly string[]): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i]!.match(/^  "([^"]+)":/)
    if (match) {
      symbols.push({ name: match[1]!, kind: "const", line: i + 1, depth: 0 })
      if (symbols.length >= 200) break
    }
  }
  return symbols
}

export function extractDocumentSymbols(content: string, path: string): DocumentSymbol[] {
  if (!content) return []
  const lines = content.split(/\r?\n/)
  const ext = fileExtension(path)
  if (ext === "md" || ext === "mdx" || ext === "markdown") return extractMarkdownSymbols(lines)
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].includes(ext)) return extractJsTsSymbols(lines)
  if (ext === "py" || ext === "pyi") return extractPythonSymbols(lines)
  if (ext === "rs") return extractRustSymbols(lines)
  if (ext === "go") return extractGoSymbols(lines)
  if (ext === "css" || ext === "scss" || ext === "less") return extractCssSymbols(lines)
  if (ext === "json" || ext === "jsonc") return extractJsonTopKeys(lines)
  return extractJsTsSymbols(lines)
}

export function filterDocumentSymbols(symbols: readonly DocumentSymbol[], query: string): DocumentSymbol[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...symbols]
  return symbols.filter(
    (sym) => sym.name.toLowerCase().includes(needle) || sym.kind.toLowerCase().includes(needle),
  )
}

export function activeDocumentSymbolAtLine(
  symbols: readonly DocumentSymbol[],
  line: number,
): DocumentSymbol | null {
  if (!Number.isFinite(line) || line < 1 || symbols.length === 0) return null
  let active: DocumentSymbol | null = null
  for (const sym of symbols) {
    if (sym.line <= line && (!active || sym.line >= active.line)) {
      active = sym
    }
  }
  return active
}
