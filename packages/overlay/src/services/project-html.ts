import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { escapeAttribute } from "entities"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import type { FileContent } from "./file-workbench"
import { projectAssetReferences, type AssetSyntax } from "../utils/project-asset-references"
import { projectModules, type ModuleEntry } from "../utils/project-modules"
import { projectWebResource } from "../utils/server-path"

type AssetKind = "style" | "script" | "image"
// A trailing comma would be consumed as a srcset candidate separator.
const UNAVAILABLE_IMAGE = "data:,unavailable"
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

  function missingImage(path: string, cause: unknown) {
    missing.set(path, new ProjectAssetError(path, cause))
    return UNAVAILABLE_IMAGE
  }

  async function imageUrl({ path, fragment }: { path: string; fragment: string }) {
    try {
      const file = await read(path)
      if (file.encoding !== "base64" || !file.mimeType?.startsWith("image/")) throw new TypeError("Unsupported preview resource")
      return "data:" + file.mimeType + ";base64," + file.content + fragment
    } catch (cause) {
      return missingImage(path, cause)
    }
  }

  function resource(reference: string, kind: AssetKind, owner: string, imports: string[] = []): Promise<string> | undefined {
    let resolved: ReturnType<typeof projectWebResource>
    try {
      resolved = projectWebResource(reference, { directory, path: owner })
    } catch (cause) {
      if (kind === "image") return Promise.resolve(missingImage(reference, cause))
      return Promise.reject(new ProjectAssetError(reference, cause))
    }
    if (!resolved) return
    if (kind === "image") return imageUrl(resolved)
    const { path } = resolved
    if (imports.includes(path)) return Promise.reject(new ProjectAssetError(path, new Error("Circular stylesheet import")))
    if (kind === "script") {
      return script(path).then(source => textUrl("javascript", source), cause => { throw new ProjectAssetError(path, cause) })
    }
    if (kind === "style" && !/\.css$/i.test(path)) {
      return Promise.reject(new ProjectAssetError(path, new TypeError("Expected a static web resource")))
    }
    return read(path).then(async (file) => {
      if (file.type !== "text" || file.encoding) throw new TypeError("Unsupported preview resource")
      const css = await resolveAssets(file.content, "stylesheet", path, [...imports, path])
      return textUrl("css", css)
    }).catch((cause) => {
      throw cause instanceof ProjectAssetError ? cause : new ProjectAssetError(path, cause)
    })
  }

  function resolveAssets(text: string, syntax: AssetSyntax, owner: string, imports: string[] = []) {
    let references: ReturnType<typeof projectAssetReferences>
    try {
      references = projectAssetReferences(text, syntax)
    } catch (cause) {
      if (syntax !== "srcset") throw cause
      const name = input.path + " [srcset]"
      missing.set(name, new ProjectAssetError(name, cause))
      return ""
    }
    const spans: Replacement[] = []
    for (const { start, end, url, kind, urlFunction } of references) {
      const value = resource(url, kind, owner, imports)
      if (!value) continue
      spans.push({ start, end, value: syntax === "srcset" ? value : value.then(uri =>
        urlFunction ? `url(${JSON.stringify(uri)})` : JSON.stringify(uri)
      ) })
    }
    return spans.length ? replaceSpans(text, spans).then(result => result.literals[0]!) : text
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
    // parse5 decodes HTML entities. Patch offsets inside that value, then
    // quote the complete changed attribute once when returning to HTML.
    const resolveAttribute = (name: "style" | "srcset") => {
      const text = attr(name)
      const range = location.attrs?.[name]
      if (!text || !range) return
      const { startOffset: start, endOffset: end } = range
      const value = resolveAssets(text, name === "style" ? "declarations" : "srcset", owner)
      if (value === text) return
      spans.push({ start, end, value: Promise.resolve(value).then(next => name + '="' + escapeAttribute(next) + '"') })
    }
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
    resolveAttribute("style")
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
      case "img":
        link("src", "image")
        resolveAttribute("srcset")
        break
      case "source":
        if (node.parentNode && "tagName" in node.parentNode && node.parentNode.tagName === "picture") resolveAttribute("srcset")
        break
      case "image": link("href", "image"); break
      case "video": link("poster", "image"); break
      case "style":
        if (location.startTag && location.endTag) {
          const start = location.startTag.endOffset, end = location.endTag.startOffset
          // Include the opening tag's final ">" so only the preview copy
          // receives the slot marker. The author's stylesheet stays intact.
          const css = resolveAssets(html.slice(start, end), "stylesheet", owner)
          spans.push({ start: start - 1, end, style: "inline", value: Promise.resolve(css) })
        }
        break
    }
  }
  if (scripts.length) {
    const graph = projectModules(scripts.map(s => s.entry), { directory, path: owner }, script)
    const first = scripts[0]!.tag
    spans.push({ start: first, end: first, value: graph.then(async ({ modules, images, failures }) => {
      for (const [path, cause] of failures) missing.set(path, new ProjectAssetError(path, cause))
      if (!modules.size && !images.size) return ""
      // Distinct URLs keep byte-identical files from sharing one module instance.
      const imports: Record<string, string> = {}
      for (const [id, source] of modules) imports[id] = textUrl("javascript", source) + "#" + id
      // Keep one copy in the map instead of embedding image bytes inside
      // each base64-encoded module. Preserve key order across disk checks.
      const assets = await Promise.all(Array.from(images, async ([id, asset]) =>
        [id, asset ? await imageUrl(asset) : UNAVAILABLE_IMAGE] as const))
      for (const [id, url] of assets) imports[id] = url
      return '<script type="importmap">' + JSON.stringify({ imports }).replaceAll("<", "\\u003c") + '</script>'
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
