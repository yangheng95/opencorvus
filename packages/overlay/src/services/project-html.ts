import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { html as markupNames, parse, type DefaultTreeAdapterMap } from "parse5"
import type { FileContent } from "./file-workbench"
import { projectAssetReferences, type AssetSyntax } from "../utils/project-asset-references"
import {
  projectModules,
  projectScriptImages,
  type ModuleEntry,
  type ProjectScript,
  type ScriptImageKey,
} from "../utils/project-modules"
import { projectWebResource } from "../utils/server-path"
import { normalizedExtension } from "../utils/file-extension"
import { type ResourceField, type ProjectMarkup } from "./project-html.preview"

export {
  type ProjectMarkup,
  PROJECT_RESOURCE_PORT,
  materializeProjectMarkup,
  previewDocument,
} from "./project-html.preview"

type AssetKind = "style" | "script" | "image"
// A trailing comma would be consumed as a srcset candidate separator.
export const UNAVAILABLE_IMAGE = "data:,unavailable"
type Replacement = { start: number; end: number; value: Promise<string>; field?: ResourceField }

export class ProjectAssetError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super(path, { cause })
  }
}

// Patch just the authored URL spans. Parsing and serializing the entire document
// would change the user's script text, whitespace and error recovery.
async function replaceSpans(text: string, spans: Replacement[], firstScript?: number): Promise<ProjectMarkup> {
  spans.sort((a, b) => a.start - b.start)
  const values = await Promise.all(spans.map(span => span.value))
  const literals: string[] = []
  const resources: ProjectMarkup["resources"] = []
  const parts: string[] = []
  let offset = 0
  let scriptStart: ProjectMarkup["scriptStart"]
  function append(end: number) {
    if (!scriptStart && firstScript !== undefined && offset <= firstScript && firstScript <= end) {
      scriptStart = { literal: literals.length, offset: parts.join("").length + firstScript - offset }
    }
    parts.push(text.slice(offset, end))
  }
  for (const [i, span] of spans.entries()) {
    append(span.start)
    if (span.field) {
      const marker = `data-oc-project-${span.field}="${resources.length}"`
      parts.push(span.field === "sheet" ? ` ${marker}>` : `${marker} ${span.field}="`)
      literals.push(parts.join(""))
      parts.length = 0
      resources.push({ field: span.field, value: values[i]! })
      if (span.field !== "sheet") parts.push('"')
    } else parts.push(values[i]!)
    offset = span.end
  }
  append(text.length)
  literals.push(parts.join(""))
  return { literals, resources, scriptStart }
}

function textUrl(type: string, value: string) {
  return "data:text/" + type + ";charset=utf-8;base64," + uint8ToBase64(new TextEncoder().encode(value))
}

type ProjectReader = (path: string, consumer?: ScriptImageKey) => Promise<FileContent>

/** A retained page can still request its own images while a new script loads. */
export async function readProjectImage(
  read: ProjectReader,
  { path, fragment }: { path: string; fragment: string },
  consumer?: ScriptImageKey,
) {
  try {
    const file = await read(path, consumer)
    if (file.type === "text" && !file.encoding && file.mimeType === "image/svg+xml") {
      return {
        value:
          "data:image/svg+xml;charset=utf-8;base64," +
          uint8ToBase64(new TextEncoder().encode(file.content)) +
          fragment,
      }
    }
    if (file.encoding !== "base64" || !file.mimeType?.startsWith("image/")) throw new TypeError("Unsupported preview resource")
    return { value: "data:" + file.mimeType + ";base64," + file.content + fragment }
  } catch (cause) {
    return { value: UNAVAILABLE_IMAGE, error: new ProjectAssetError(path, cause) }
  }
}

/** Materialize a single draft. Only project files use the editor's scoped reader. */
export async function projectHtml(input: {
  html: string
  directory: string
  path: string
  read: ProjectReader
}) {
  const { html, directory, read } = input
  const sources: ProjectScript[] = []
  const links: NonNullable<ProjectMarkup["links"]> = []
  const originals = new Map<string, string>()
  const imageKey = (image: { path: string; fragment: string }) => image.path + "\0" + image.fragment
  const missing = new Map<string, ProjectAssetError>()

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

  async function imageUrl(image: { path: string; fragment: string }) {
    const { value, error } = await readProjectImage(read, image)
    if (error) missing.set(image.path, error)
    else originals.set(imageKey(image), value)
    return value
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
      return script(path).then(source => {
        sources.push({ source, sourceType: "script" })
        return textUrl("javascript", source)
      }, cause => { throw new ProjectAssetError(path, cause) })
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
  const elements: { node: DefaultTreeAdapterMap["element"]; templateStart?: number }[] = []
  function visit(node: DefaultTreeAdapterMap["node"], templateStart?: number) {
    if ("tagName" in node) elements.push({ node, templateStart })
    if ("content" in node) visit(node.content, templateStart ?? node.sourceCodeLocation?.startOffset)
    else if ("childNodes" in node) {
      for (const child of node.childNodes) visit(child, templateStart)
    }
  }
  visit(document)
  const base = elements.find(({ node, templateStart }) =>
    templateStart === undefined && node.tagName === "base" && node.attrs.some(attr => attr.name === "href")
  )?.node
  const href = base?.attrs.find(attr => attr.name === "href")?.value.trim()
  let owner = input.path
  if (href && !/^[?#]/.test(href)) {
    const resolved = projectWebResource(href.endsWith("/") ? href + "index.html" : href, input)
    if (!resolved) return { markup: { literals: [html], resources: [] }, missing }
    owner = resolved.path
  }

  const spans: Replacement[] = []
  const scripts: { entry: ModuleEntry; tag: number; start: number; end: number }[] = []
  const dataAttributes = new Map<string, Set<string>>()
  let firstScript: number | undefined
  for (const { node, templateStart } of elements) {
    const location = node.sourceCodeLocation
    if (!location) continue
    for (const { name, value } of node.attrs) {
      if (!name.startsWith("data-") || !value) continue
      const values = dataAttributes.get(name) ?? new Set<string>()
      values.add(value)
      dataAttributes.set(name, values)
    }
    // parse5 splits foreign attributes into prefix and local name, but
    // indexes their source spans by qualified name. Match both identically.
    const attr = (name: string) => node.attrs.find(a => (a.prefix ? `${a.prefix}:${a.name}` : a.name) === name)?.value
    const hrefName = node.namespaceURI === markupNames.NS.SVG && attr("href") === undefined ? "xlink:href" : "href"
    // Store decoded values so attribute updates use the same strings as
    // the browser. Only previewDocument encodes them for the initial HTML.
    const resolveAttribute = (name: "style" | "srcset") => {
      const text = attr(name)
      const range = location.attrs?.[name]
      if (!text || !range) return
      const { startOffset: start, endOffset: end } = range
      const value = resolveAssets(text, name === "style" ? "declarations" : "srcset", owner)
      if (value === text) return
      spans.push({ start, end, field: name, value: Promise.resolve(value) })
    }
    const link = (name: "src" | "href" | "xlink:href" | "poster", kind: AssetKind) => {
      const url = attr(name)
      const range = location.attrs?.[name]
      if (!url || !range) return
      const value = resource(url, kind, owner)
      if (value) spans.push({
        start: range.startOffset, end: range.endOffset,
        field: kind === "script" ? undefined : name,
        value: kind === "script" ? value.then(uri => name + '="' + uri + '"') : value,
      })
    }
    resolveAttribute("style")
    switch (node.tagName) {
      case "a": {
        const href = attr(hrefName)
        const range = location.attrs?.[hrefName]
        const download = attr("download") !== undefined
        if (!href || !range || (!download && !normalizedExtension(href.split(/[?#]/, 1)[0]))) break
        let page: ReturnType<typeof projectWebResource>
        try {
          page = projectWebResource(href, { directory, path: owner })
        } catch (cause) {
          missing.set(href, new ProjectAssetError(href, cause))
          spans.push({ start: range.startOffset, end: range.endOffset, value: Promise.resolve('aria-disabled="true"') })
          // Removing a rejected href must not activate a shadowed SVG link.
          const shadowed = node.namespaceURI === markupNames.NS.SVG && hrefName === "href" && location.attrs?.["xlink:href"]
          if (shadowed) spans.push({ start: shadowed.startOffset, end: shadowed.endOffset, value: Promise.resolve("") })
          break
        }
        if (!page) break
        const index = links.push({ ...page, href, download }) - 1
        spans.push({ start: range.startOffset, end: range.startOffset,
          value: Promise.resolve(`data-project-page="${index}" `) })
        break
      }
      case "script": {
        const tag = templateStart ?? location.startOffset
        firstScript = Math.min(firstScript ?? tag, tag)
        const type = attr("type")?.trim().toLowerCase()
        if (type !== "module") {
          const data = type && baseMediaType(type) === "application/json"
          if (!data) {
            if (type && !/^(?:text|application)\/(?:java|ecma)script$/.test(type)) break
            link("src", "script")
          }
          if (attr("src") === undefined && location.startTag && location.endTag) {
            sources.push({
              source: html.slice(location.startTag.endOffset, location.endTag.startOffset),
              sourceType: data ? "json" : "script",
            })
          }
          break
        }
        // The shared import map must execute outside inert template content.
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
      case "image": link(hrefName, "image"); break
      case "video": link("poster", "image"); break
      case "style":
        if (location.startTag && location.endTag) {
          const start = location.startTag.endOffset, end = location.endTag.startOffset
          // Include the opening tag's final ">" so only the preview copy
          // receives the slot marker. The author's stylesheet stays intact.
          const css = resolveAssets(html.slice(start, end), "stylesheet", owner)
          spans.push({ start: start - 1, end, field: "sheet", value: Promise.resolve(css) })
        }
        break
    }
  }
  if (scripts.length) {
    const graph = projectModules(scripts.map(s => s.entry), { directory, path: owner }, script)
    const first = scripts[0]!.tag
    spans.push({ start: first, end: first, value: graph.then(async ({ roots, modules, images, failures }) => {
      for (const [i, source] of roots.entries()) {
        if (source && "source" in scripts[i]!.entry) sources.push({ source, sourceType: "module" })
      }
      for (const source of modules.values()) sources.push({ source, sourceType: "module" })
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
  const markup = await replaceSpans(html, spans, firstScript)
  // Match after all reads, regardless of whether the link preceded the
  // image. Only the host can associate a link with loaded image bytes.
  if (links.length) {
    for (const link of links) {
      if (!link.download) link.original = originals.get(imageKey(link))
    }
    markup.links = links
  }
  markup.basePath = owner
  markup.images = await projectScriptImages(sources, { directory, path: owner }, dataAttributes, links)
  return { markup, missing }
}
