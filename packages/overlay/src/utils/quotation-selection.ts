export type QuotationTreeNode =
  | { kind: "text"; text: string }
  | {
      kind: "element"
      tag: string
      mathSource?: string
      katexMathml?: boolean
      children: readonly QuotationTreeNode[]
    }
  | { kind: "fragment"; children: readonly QuotationTreeNode[] }

const STRUCTURAL_WHITESPACE_CONTAINERS = new Set([
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "COLGROUP",
  "UL",
  "OL",
  "DL",
])

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "LI",
  "TR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "DT",
  "DD",
  "HR",
])

const CELL_TAGS = new Set(["TD", "TH"])

export function taskMarker(checked: boolean): string {
  return checked ? "[x]" : "[ ]"
}

export function deletedText(text: string): string {
  return text.trim() ? "~~" + text + "~~" : text
}

function isDeletion(tag: string) {
  return tag === "DEL" || tag === "S"
}

function isStructuralOrBlock(node: QuotationTreeNode | undefined): boolean {
  return node?.kind === "element" && (BLOCK_TAGS.has(node.tag) || STRUCTURAL_WHITESPACE_CONTAINERS.has(node.tag))
}

function serializeInline(nodes: readonly QuotationTreeNode[], inPre: boolean): string {
  const out: string[] = []
  for (const node of nodes) {
    if (node.kind === "text") {
      out.push(inPre ? node.text : node.text.replace(/\r?\n[\t ]*/g, " "))
      continue
    }
    if (node.kind === "fragment") {
      out.push(serializeInline(node.children, inPre))
      continue
    }
    if (node.katexMathml) continue
    if (node.mathSource !== undefined) {
      out.push(node.mathSource)
      continue
    }
    if (node.tag === "BR") {
      out.push("\n")
      continue
    }
    const childPre = inPre || node.tag === "PRE"
    const inner = serializeInline(node.children, childPre)
    out.push(isDeletion(node.tag) ? deletedText(inner) : inner)
  }
  return out.join("")
}

function serializeTableRow(rowChildren: readonly QuotationTreeNode[]): string {
  const cells: string[] = []
  let loose = ""
  const flushLoose = () => {
    const trimmed = loose.trim()
    if (trimmed) cells.push(trimmed)
    loose = ""
  }
  for (const child of rowChildren) {
    if (child.kind === "element" && CELL_TAGS.has(child.tag)) {
      flushLoose()
      const text = serializeInline(child.children, false)
        .replace(/[ \t\f\v]+/g, " ")
        .trim()
      cells.push(text)
    } else if (child.kind === "text" && !/\S/.test(child.text)) {
      continue
    } else {
      loose += serializeInline([child], false)
    }
  }
  flushLoose()
  return cells.join("\t")
}

/**
 * Serialize selections containing math, deleted text or task markers alongside
 * tables, lists, paragraphs, and preformatted code blocks.
 * Substitutes `[data-math-source]`, drops `.katex-mathml`, ignores HTML
 * structural formatting whitespace, joins table cells with `\t`, separates
 * rows/blocks with `\n`, and preserves literal `<pre>` indentation.
 */
export function serializeQuotationTree(root: QuotationTreeNode, fallbackText: string): string {
  const chunks: string[] = []
  const ensureLineBreak = () => {
    if (chunks.length === 0) return
    const last = chunks[chunks.length - 1]!
    if (!last.endsWith("\n")) chunks.push("\n")
  }
  const hasVisibleContent = () => chunks.some((chunk) => /\S/.test(chunk))

  const walkChildren = (children: readonly QuotationTreeNode[], parentTag: string, inPre: boolean) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]!
      if (child.kind === "text") {
        if (inPre) {
          chunks.push(child.text)
          continue
        }
        if (!/\S/.test(child.text)) {
          if (STRUCTURAL_WHITESPACE_CONTAINERS.has(parentTag)) continue
          const prev = children[i - 1]
          const next = children[i + 1]
          if (!prev || !next || isStructuralOrBlock(prev) || isStructuralOrBlock(next)) continue
          chunks.push(" ")
          continue
        }
        let normalized = child.text.replace(/\r?\n[\t ]*/g, " ")
        if (chunks.length === 0 || chunks[chunks.length - 1]!.endsWith("\n")) {
          normalized = normalized.replace(/^[ \t]+/, "")
        }
        chunks.push(normalized)
        continue
      }
      if (child.kind === "fragment") {
        walkChildren(child.children, parentTag, inPre)
        continue
      }
      if (child.katexMathml) continue
      if (child.mathSource !== undefined) {
        chunks.push(child.mathSource)
        continue
      }
      if (child.tag === "BR") {
        chunks.push("\n")
        continue
      }
      if (isDeletion(child.tag)) {
        chunks.push(serializeInline([child], inPre))
        continue
      }
      if (child.tag === "TR") {
        const rowText = serializeTableRow(child.children)
        if (rowText) {
          if (hasVisibleContent()) ensureLineBreak()
          chunks.push(rowText)
          ensureLineBreak()
        }
        continue
      }
      if (CELL_TAGS.has(child.tag)) {
        const cellText = serializeInline(child.children, false)
          .replace(/[ \t\f\v]+/g, " ")
          .trim()
        if (cellText) chunks.push(cellText)
        continue
      }
      if (child.tag === "PRE") {
        const preText = serializeInline(child.children, true)
        if (preText) {
          if (hasVisibleContent()) ensureLineBreak()
          chunks.push(preText)
          ensureLineBreak()
        }
        continue
      }
      const isBlock = BLOCK_TAGS.has(child.tag)
      if (isBlock && hasVisibleContent()) ensureLineBreak()
      walkChildren(child.children, child.tag, inPre)
      if (isBlock && hasVisibleContent()) ensureLineBreak()
    }
  }

  if (root.kind === "fragment") {
    // Selecting across cells of one row leaves the TR outside the fragment.
    if (root.children.some(child => child.kind === "element" && CELL_TAGS.has(child.tag))) {
      return serializeTableRow(root.children)
    }
    walkChildren(root.children, "", false)
  } else {
    walkChildren([root], "", false)
  }

  const serialized = chunks.join("").replace(/^\n+|\n+$/g, "")
  return serialized.trim() ? serialized : fallbackText
}

function domNodeToQuotationTree(node: Node): QuotationTreeNode | undefined {
  if (node.nodeType === Node.TEXT_NODE) {
    return { kind: "text", text: node.nodeValue ?? "" }
  }
  if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    const children: QuotationTreeNode[] = []
    for (const child of Array.from(node.childNodes)) {
      const converted = domNodeToQuotationTree(child)
      if (converted) children.push(converted)
    }
    return { kind: "fragment", children }
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      return { kind: "text", text: taskMarker(el.checked) }
    }
    const katexMathml = el.classList.contains("katex-mathml")
    const mathSource = el.dataset?.mathSource
    const children: QuotationTreeNode[] = []
    if (!katexMathml && mathSource === undefined) {
      for (const child of Array.from(el.childNodes)) {
        const converted = domNodeToQuotationTree(child)
        if (converted) children.push(converted)
      }
    }
    return {
      kind: "element",
      tag: el.tagName.toUpperCase(),
      mathSource,
      katexMathml,
      children,
    }
  }
  return undefined
}

export function serializeQuotationRange(range: Range, selectedText: string): string {
  const element = (node: Node) => node instanceof Element ? node : node.parentElement
  const ancestor = element(range.commonAncestorContainer)
  const math = ancestor?.closest<HTMLElement>("[data-math-source]")?.dataset.mathSource
  let text = math || selectedText
  if (!math && range.commonAncestorContainer.nodeType !== Node.TEXT_NODE) {
    const fragment = range.cloneContents()
    if (fragment.querySelector('[data-math-source], .katex, .katex-mathml, del, s, input[type="checkbox"]')) {
      const tree = domNodeToQuotationTree(fragment)
      if (tree) text = serializeQuotationTree(tree, selectedText)
    }
  }
  // cloneContents omits a common ancestor and the marker preceding a selected label.
  if (ancestor?.closest("del, s")) text = deletedText(text)
  const firstItem = element(range.startContainer)?.closest("li")
  const box = firstItem?.querySelector<HTMLInputElement>(
    ':scope > input[type="checkbox"], :scope > p:first-child > input[type="checkbox"]',
  )
  if (box && !range.intersectsNode(box)) text = taskMarker(box.checked) + " " + text.trimStart()
  return text
}
