import { parser as cssParser } from "@lezer/css"
import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import type { FileContent } from "./file-workbench"
import { projectModules, type ModuleEntry } from "../utils/project-modules"
import { projectWebResource } from "../utils/server-path"

type AssetKind = "style" | "script" | "image"
type Replacement = { start: number; end: number; value: Promise<string>; style?: "inline" | "link" }

// Literal markup surrounds each independently replaceable stylesheet. Script
// text, resolved modules, media and all other markup stay in the literals.
export type ProjectMarkup = { literals: string[]; styles: string[] }

export class ProjectAssetError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super(path, { cause })
  }
}

export const PROJECT_PAGE_LINK = "opencorvus-project-page"
export const PROJECT_STYLE_PORT = "opencorvus-project-styles"

export function previewDocument(page: ProjectMarkup, revision: number) {
  const { literals, styles } = page
  if (!styles.length) return literals[0]!
  // The frame creates the channel. A subsequent navigation of the frame
  // cannot inherit the receiving port or read another project's styles.
  return literals.map((text, index) => text + (styles[index] ?? "")).join("") + `<script>
    (() => {
      const nodes = Array.from({ length: ${styles.length} }, (_, i) =>
        document.querySelector('[data-oc-project-style="' + i + '"]'))
      if (nodes.some(node => !node || !node.matches("style, link[rel~=stylesheet]"))) return
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = ({ data }) => {
        if (nodes.some(node => !node.isConnected)) {
          port1.postMessage("detached")
          port1.close()
          return
        }
        for (const [index, value] of data) {
          const node = nodes[index]
          if (node.localName === "style") node.textContent = value
          else node.href = value
        }
      }
      addEventListener("pagehide", () => {
        port1.postMessage("retired")
        port1.close()
      }, { once: true })
      parent.postMessage({ type: "${PROJECT_STYLE_PORT}", revision: ${revision} },
        ${JSON.stringify(location.origin)}, [port2])
    })()
  </script>`
}

// An opaque sandbox cannot delegate a click through the parent DOM. Send only
// an index into this preview's static links, never a path or a host command.
function pageNavigation() {
  return `<script>
    document.addEventListener("click", function(event) {
      const link = event.target.closest?.("a[data-project-page]")
      if (!link || event.defaultPrevented || !event.isTrusted) return
      event.preventDefault()
      parent.postMessage({type: "${PROJECT_PAGE_LINK}", index: Number(link.dataset.projectPage)}, ${JSON.stringify(location.origin)})
    })
  </script>`
}

// Patch just the authored URL spans. Parsing and serializing the entire document
// would change the user's script text, whitespace and error recovery.
async function replaceSpans(text: string, spans: Replacement[]): Promise<ProjectMarkup> {
  if (!spans.length) return { literals: [text], styles: [] }
  spans.sort((a, b) => a.start - b.start)
  const values = await Promise.all(spans.map(span => span.value))
  const literals: string[] = []
  const styles: string[] = []
  const parts: string[] = []
  let offset = 0
  for (const [i, span] of spans.entries()) {
    parts.push(text.slice(offset, span.start))
    if (span.style) {
      const marker = `data-oc-project-style="${styles.length}"`
      parts.push(span.style === "link" ? `${marker} href="` : ` ${marker}>`)
      literals.push(parts.join(""))
      parts.length = 0
      styles.push(values[i]!)
      if (span.style === "link") parts.push('"')
    } else parts.push(values[i]!)
    offset = span.end
  }
  parts.push(text.slice(offset))
  literals.push(parts.join(""))
  return { literals, styles }
}

function textUrl(type: string, value: string) {
  return "data:text/" + type + ";charset=utf-8;base64," + uint8ToBase64(new TextEncoder().encode(value))
}

/** Materialize a single draft. Only project files use the editor's scoped reader. */
export async function projectHtml(input: {
  html: string
  directory: string
  path: string
  read: (path: string) => Promise<FileContent>
}) {
  const { html, directory } = input
  const reads = new Map<string, Promise<FileContent>>()
  const pages: string[] = []
  const missing = new Map<string, ProjectAssetError>()
  function read(path: string) {
    let pending = reads.get(path)
    if (!pending) {
      pending = input.read(path)
      reads.set(path, pending)
    }
    return pending
  }

  async function script(path: string) {
    if (!/\.(?:m?js|cjs)$/i.test(path)) throw new TypeError("Expected a static script")
    const file = await read(path)
    if (file.type !== "text" || file.encoding) throw new TypeError("Unsupported preview resource")
    return file.content
  }

  function resource(reference: string, kind: AssetKind, owner: string, imports: string[] = []): Promise<string> | undefined {
    let resolved: ReturnType<typeof projectWebResource>
    try {
      resolved = projectWebResource(reference, { directory, path: owner })
    } catch (cause) {
      return Promise.reject(new ProjectAssetError(reference, cause))
    }
    if (!resolved) return
    const { path, fragment } = resolved
    if (imports.includes(path)) return Promise.reject(new ProjectAssetError(path, new Error("Circular stylesheet import")))
    if (kind === "script") {
      return script(path).then(source => textUrl("javascript", source), cause => { throw new ProjectAssetError(path, cause) })
    }
    if (kind === "style" && !/\.css$/i.test(path)) {
      return Promise.reject(new ProjectAssetError(path, new TypeError("Expected a static web resource")))
    }
    return read(path).then(async (file) => {
      if (kind === "image" && file.encoding === "base64" && file.mimeType?.startsWith("image/")) {
        return "data:" + file.mimeType + ";base64," + file.content + fragment
      }
      if (kind === "image" || file.type !== "text" || file.encoding) throw new TypeError("Unsupported preview resource")
      const css = await stylesheet(file.content, path, [...imports, path])
      return textUrl("css", css)
    }).catch((cause) => {
      const error = cause instanceof ProjectAssetError ? cause : new ProjectAssetError(path, cause)
      if (kind !== "image") throw error
      // Leave the browser's alt text available and never load a missing
      // relative image from the embedding application's address.
      missing.set(path, error)
      return "data:,"
    })
  }

  async function stylesheet(css: string, owner: string, imports: string[]) {
    const spans: Replacement[] = []
    cssParser.parse(css).iterate({
      enter(ref) {
        if (ref.name !== "StringLiteral" && ref.name !== "ParenthesizedContent") return
        const parent = ref.node.parent
        const call = parent?.name === "ArgList" ? parent.parent : parent
        const tag = call?.firstChild
        const url = tag && css.slice(tag.from, tag.to).toLowerCase() === "url"
        const imported = (url ? call?.parent : parent)?.name === "ImportStatement"
        if (!url && !imported) return
        const reference = ref.name === "StringLiteral" ? css.slice(ref.from + 1, ref.to - 1) : css.slice(ref.from, ref.to)
        const value = resource(reference, imported ? "style" : "image", owner, imports)
        if (value) spans.push({ start: ref.from, end: ref.to, value: value.then(uri => JSON.stringify(uri)) })
      },
    })
    return (await replaceSpans(css, spans)).literals[0]!
  }

  const document = parse(html, { sourceCodeLocationInfo: true })
  const elements: DefaultTreeAdapterMap["element"][] = []
  function visit(node: DefaultTreeAdapterMap["node"]) {
    if ("tagName" in node) elements.push(node)
    if ("childNodes" in node) node.childNodes.forEach(visit)
  }
  visit(document)
  const base = elements.find(node => node.tagName === "base" && node.attrs.some(attr => attr.name === "href"))
  const href = base?.attrs.find(attr => attr.name === "href")?.value.trim()
  let owner = input.path
  if (href && !/^[?#]/.test(href)) {
    const resolved = projectWebResource(href.endsWith("/") ? href + "index.html" : href, input)
    if (!resolved) return { markup: { literals: [html], styles: [] }, pages, missing }
    owner = resolved.path
  }

  const spans: Replacement[] = []
  const scripts: { entry: ModuleEntry; tag: number; start: number; end: number }[] = []
  for (const node of elements) {
    const location = node.sourceCodeLocation
    if (!location) continue
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value
    const link = (name: string, kind: AssetKind) => {
      const url = attr(name)
      const range = location.attrs?.[name]
      if (!url || !range) return
      const value = resource(url, kind, owner)
      if (value) spans.push({
        start: range.startOffset, end: range.endOffset,
        style: kind === "style" ? "link" : undefined,
        value: kind === "style" ? value : value.then(uri => name + '="' + uri + '"'),
      })
    }
    switch (node.tagName) {
      case "a": {
        const href = attr("href")
        const range = location.attrs?.href
        if (!href || !range || attr("download") !== undefined || !/\.html?(?:[?#]|$)/i.test(href)) break
        let page: ReturnType<typeof projectWebResource>
        try {
          page = projectWebResource(href, { directory, path: owner })
        } catch (cause) {
          missing.set(href, new ProjectAssetError(href, cause))
          spans.push({ start: range.startOffset, end: range.endOffset, value: Promise.resolve('aria-disabled="true"') })
          break
        }
        if (!page) break
        const index = pages.push(page.path) - 1
        spans.push({ start: range.startOffset, end: range.endOffset,
          value: Promise.resolve(`href="#project-page-${index}" data-project-page="${index}"`) })
        break
      }
      case "script": {
        if (attr("type")?.trim().toLowerCase() !== "module") {
          link("src", "script")
          break
        }
        const tag = location.startOffset
        const src = attr("src")
        const range = location.attrs?.src
        if (src && range) {
          scripts.push({ entry: { src }, tag, start: range.startOffset, end: range.endOffset })
        } else if (src === undefined && location.startTag && location.endTag) {
          const start = location.startTag.endOffset, end = location.endTag.startOffset
          scripts.push({ entry: { source: html.slice(start, end) }, tag, start, end })
        }
        break
      }
      case "link":
        if (attr("rel")?.toLowerCase().split(/\s+/).includes("stylesheet")) link("href", "style")
        break
      case "img": link("src", "image"); break
      case "image": link("href", "image"); break
      case "video": link("poster", "image"); break
      case "style":
        if (location.startTag && location.endTag) {
          const start = location.startTag.endOffset, end = location.endTag.startOffset
          // Include the opening tag's final ">" so only the preview copy
          // receives the slot marker. The author's stylesheet stays intact.
          spans.push({ start: start - 1, end, style: "inline", value: stylesheet(html.slice(start, end), owner, []) })
        }
        break
    }
  }
  if (scripts.length) {
    const graph = projectModules(scripts.map(s => s.entry), { directory, path: owner }, script)
    const first = scripts[0]!.tag
    spans.push({ start: first, end: first, value: graph.then(({ modules, failures }) => {
      for (const [path, cause] of failures) missing.set(path, new ProjectAssetError(path, cause))
      if (!modules.size) return ""
      // Distinct URLs keep byte-identical files from sharing one module instance.
      const imports: Record<string, string> = {}
      for (const [id, source] of modules) imports[id] = textUrl("javascript", source) + "#" + id
      return '<script type="importmap">' + JSON.stringify({ imports }) + '</script>'
    }) })
    for (const [index, { entry, start, end }] of scripts.entries()) {
      spans.push({ start, end, value: graph.then(({ roots }) => {
        const root = roots[index]
        if (root === undefined) return html.slice(start, end)
        if ("source" in entry) return root
        // Import maps resolve specifiers, not script src attributes.
        return 'src="' + textUrl("javascript", "import " + JSON.stringify(root)) + '"'
      }) })
    }
  }
  const markup = await replaceSpans(html, spans)
  if (pages.length) markup.literals[markup.styles.length] += pageNavigation()
  return { markup, pages, missing }
}
