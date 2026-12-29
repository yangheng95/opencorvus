import type { Language, LanguageDescription } from "@codemirror/language"
import { parseTree } from "jsonc-parser"
import { createMemo, createRoot, createSignal, onCleanup, type Accessor } from "solid-js"
import { editorLanguage } from "../components/ui/code-editor-language"
import { lexMarkdown } from "./markdown"

type DocumentSymbolKind = "heading" | "class" | "interface" | "type" | "function" | "const" | "section"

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

function createLineIndex(content: string) {
  const starts = [0]
  for (const newline of content.matchAll(/\r\n?|\n/g)) starts.push(newline.index + newline[0].length)
  return (offset: number) => {
    // The number of line starts at or before the offset is its one-based line.
    let low = 1, high = starts.length
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (starts[mid] <= offset) low = mid + 1
      else high = mid
    }
    return low
  }
}

function extractMarkdownSymbols(content: string): DocumentSymbol[] {
  // Marked normalizes line endings before producing raw token spans.
  const source = content.replace(/\r\n?/g, "\n")
  const lineAt = createLineIndex(source)
  const symbols: DocumentSymbol[] = []
  let cursor = 0
  for (const token of lexMarkdown(source, false)) {
    const offset = source.indexOf(token.raw, cursor)
    if (offset < 0) continue
    cursor = offset + token.raw.length
    if (token.type !== "heading") continue
    symbols.push({
      name: token.text,
      kind: "heading",
      line: lineAt(offset),
      depth: token.depth,
      detail: `H${token.depth}`,
    })
  }
  return symbols
}

type SymbolParser = Language["parser"]
type SyntaxNode = ReturnType<SymbolParser["parse"]>["topNode"]

// Only grammar availability crosses an async boundary. Each subscriber parses
// its current draft, so loading a grammar cannot publish a previous tab's symbols.
const symbolParsers = new Map<string, Accessor<SymbolParser | undefined>>()

function symbolParser(language: LanguageDescription) {
  const cached = symbolParsers.get(language.name)
  if (cached) return cached()
  const [parser, setParser] = createSignal(language.support?.language.parser)
  symbolParsers.set(language.name, parser)
  if (!language.support) {
    void language.load().then(
      support => setParser(support.language.parser),
      () => symbolParsers.delete(language.name),
    )
  }
  return parser()
}

function isFunctionBinding(name: SyntaxNode): boolean {
  // Each binding has its own initializer, even in a comma-separated declaration.
  let value = name.nextSibling
  while (value && value.name !== "," && !value.type.is("Expression")) value = value.nextSibling
  while (value && (value.name === "ParenthesizedExpression" || value.name === "PrefixCast" ||
    (value.name === "BinaryExpression" && (value.getChild("as") || value.getChild("satisfies"))))) {
    value = value.getChild("Expression")
  }
  return value?.name === "ArrowFunction" || value?.name === "FunctionExpression"
}

function extractJsTsSymbols(content: string, parser: SymbolParser): DocumentSymbol[] {
  const lineAt = createLineIndex(content)
  const symbols: DocumentSymbol[] = []
  let depth = 0
  function add(name: SyntaxNode | null, kind: DocumentSymbolKind, detail?: string) {
    if (!name || name.from === name.to) return
    symbols.push({
      name: content.slice(name.from, name.to), kind, line: lineAt(name.from), depth,
      ...(detail ? { detail } : {}),
    })
  }

  const tree = parser.parse(content)
  tree.cursor().iterate(ref => {
    switch (ref.name) {
      case "LineComment":
      case "BlockComment":
      case "String":
      case "TemplateString":
        return false
      case "ClassBody":
      case "Block":
        depth++
        break
      case "FunctionDeclaration":
      case "AmbientFunctionDeclaration":
        add(ref.node.getChild("VariableDefinition"), "function")
        break
      case "ClassDeclaration":
        add(ref.node.getChild("VariableDefinition"), "class")
        break
      case "InterfaceDeclaration":
        add(ref.node.getChild("TypeDefinition"), "interface")
        break
      case "TypeAliasDeclaration":
        add(ref.node.getChild("TypeDefinition"), "type", "alias")
        break
      case "EnumDeclaration":
        add(ref.node.getChild("TypeDefinition"), "const", "enum")
        break
      case "MethodDeclaration": {
        const method = ref.node
        if (method.parent?.name !== "ClassBody") break
        const name = method.getChild("PropertyDefinition") ?? method.getChild("PrivatePropertyDefinition")
          ?? method.getChild("String") ?? method.getChild("Number") ?? method.getChild("Expression")
        add(name, "function", "method")
        break
      }
      case "VariableDefinition": {
        const name = ref.node
        const declaration = name.parent
        if (declaration?.name !== "VariableDeclaration") break
        let scope = declaration.parent
        if (scope?.name === "AmbientDeclaration") scope = scope.parent
        if (scope?.name !== "Script" && scope?.name !== "ExportDeclaration") break
        if (isFunctionBinding(name)) add(name, "function")
        else add(name, "const", declaration.getChild("const") ? undefined : "variable")
        break
      }
    }
  }, ref => {
    if (ref.name === "ClassBody" || ref.name === "Block") depth--
  })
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

function extractJsonTopKeys(content: string, ext: "json" | "jsonc"): DocumentSymbol[] {
  const root = parseTree(content, undefined, {
    allowTrailingComma: ext === "jsonc",
    disallowComments: ext !== "jsonc",
  })
  if (root?.type !== "object") return []
  const lineAt = createLineIndex(content)
  const symbols: DocumentSymbol[] = []
  for (const property of root.children ?? []) {
    const key = property.children?.[0]
    if (property.type !== "property" || key?.type !== "string") continue
    symbols.push({ name: key.value, kind: "const", line: lineAt(key.offset), depth: 0 })
    if (symbols.length === 200) break
  }
  return symbols
}

export function extractDocumentSymbols(content: string, path: string): DocumentSymbol[] {
  if (!content) return []
  const ext = fileExtension(path)
  if (ext === "md" || ext === "mdx" || ext === "markdown") return extractMarkdownSymbols(content)
  if (ext === "json" || ext === "jsonc") return extractJsonTopKeys(content, ext)
  const lines = () => content.split(/\r\n?|\n/)
  if (ext === "py" || ext === "pyi") return extractPythonSymbols(lines())
  if (ext === "rs") return extractRustSymbols(lines())
  if (ext === "go") return extractGoSymbols(lines())
  if (ext === "css" || ext === "scss" || ext === "less") return extractCssSymbols(lines())

  const language = editorLanguage(path)
  if (!language || !["JavaScript", "TypeScript", "JSX", "TSX"].includes(language.name)) return []
  const parser = symbolParser(language)
  return parser ? extractJsTsSymbols(content, parser) : []
}

type SymbolSource = { content: string; path: string }
type SharedSymbols = { read: Accessor<DocumentSymbol[]>; readers: number; dispose: () => void }
const activeSymbols = new Map<string, Map<string, SharedSymbols>>()

// The outline and picker share one computation for an identical draft. Release
// both the content key and its grammar subscription with the last reader.
function retainDocumentSymbols({ path, content }: SymbolSource) {
  const drafts = activeSymbols.get(path) ?? new Map<string, SharedSymbols>()
  const existing = drafts.get(content)
  const shared = existing ?? createRoot(dispose => ({
    read: createMemo(() => extractDocumentSymbols(content, path)),
    readers: 0,
    dispose,
  }), null)
  if (!existing) {
    drafts.set(content, shared)
    activeSymbols.set(path, drafts)
  }
  shared.readers++
  onCleanup(() => {
    if (--shared.readers) return
    shared.dispose()
    drafts.delete(content)
    if (!drafts.size) activeSymbols.delete(path)
  })
  return shared.read
}

export function createDocumentSymbols(source: Accessor<SymbolSource | undefined>) {
  const current = createMemo(source, undefined, {
    equals: (a, b) => a?.path === b?.path && a?.content === b?.content,
  })
  const read = createMemo(() => {
    const file = current()
    if (file?.content) return retainDocumentSymbols(file)
  })
  return () => read()?.() ?? []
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
