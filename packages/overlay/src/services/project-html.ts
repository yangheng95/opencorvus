import { uint8ToBase64 } from "@opencorvus-ai/transport-protocol"
import { baseMediaType } from "@opencorvus-ai/util/mime"
import { escapeAttribute } from "entities"
import { html as markupNames, parse, type DefaultTreeAdapterMap } from "parse5"
import type { FileContent } from "./file-workbench"
import { projectAssetReferences, type AssetSyntax } from "../utils/project-asset-references"
import { projectModules, projectScriptImages, type ModuleEntry, type ProjectLink, type ProjectScript, type ScriptImageKey, type ScriptImages } from "../utils/project-modules"
import { projectWebResource } from "../utils/server-path"
import { normalizedExtension } from "../utils/file-extension"

type AssetKind = "style" | "script" | "image"
// A trailing comma would be consumed as a srcset candidate separator.
export const UNAVAILABLE_IMAGE = "data:,unavailable"
const RESOURCE_FIELDS = {
  sheet: "style",
  href: "link[rel~=stylesheet], image",
  "xlink:href": "image",
  src: "img",
  srcset: "img, source",
  poster: "video",
  style: "*",
}
type ResourceField = keyof typeof RESOURCE_FIELDS
type Replacement = { start: number; end: number; value: Promise<string>; field?: ResourceField }

// Keep script text and the module graph in the literals. Only declarative
// resources can be updated in place without restarting the document.
export type ProjectMarkup = {
  literals: string[]
  resources: { field: ResourceField; value: string }[]
  images?: ScriptImages
  links?: (ProjectLink & { download: boolean; original?: string })[]
  scriptStart?: { literal: number; offset: number }
}

export class ProjectAssetError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super(path, { cause })
  }
}

export const PROJECT_RESOURCE_PORT = "opencorvus-project-resources"

export function materializeProjectMarkup(page: ProjectMarkup): string {
  const { literals, resources } = page
  return literals.map((text, index) => {
    const slot = resources[index]
    if (!slot) return text
    return text + (slot.field === "sheet" ? slot.value : escapeAttribute(slot.value))
  }).join("")
}

export function previewDocument(page: ProjectMarkup, revision: number) {
  const { literals, resources, images } = page
  // The frame creates the channel. A subsequent navigation of the frame
  // cannot inherit the receiving port or read another project's resources.
  const bridge = `<script>
    (() => {
      const targets = ${JSON.stringify(RESOURCE_FIELDS)}
      const fields = ${JSON.stringify(resources.map(resource => resource.field))}
      const names = new Set(fields)
      const selector = ["template", ...Array.from(names, name => "[" + CSS.escape("data-oc-project-" + name) + "]")].join(",")
      // Templates have their own document fragments. A slot can be present
      // in the template and in any number of copies made since the last edit.
      function resourceSlots() {
        const slots = fields.map(() => [])
        const roots = [document]
        for (const root of roots) {
          for (const node of root.querySelectorAll(selector)) {
            if (node.localName === "template" && node.content) roots.push(node.content)
            for (const name of names) {
              const index = node.getAttribute("data-oc-project-" + name)
              if (index !== null && fields[index] === name && node.matches(targets[name])) slots[index].push(node)
            }
          }
        }
        return slots
      }
      // Updating opacity, for example, reserializes the entire style attribute.
      // Compare individual declarations in the browser's own representation.
      function styleChanges(previous, value) {
        const before = document.createElement("span").style
        const after = document.createElement("span").style
        before.cssText = previous
        after.cssText = value
        const matches = (style, name) => style.getPropertyValue(name) === before.getPropertyValue(name) &&
          style.getPropertyPriority(name) === before.getPropertyPriority(name)
        const changed = Array.from(new Set([...before, ...after])).filter(name => !matches(after, name))
        return style => {
          for (const name of changed) {
            if (matches(style, name)) style.setProperty(name, after.getPropertyValue(name), after.getPropertyPriority(name))
          }
        }
      }
      const { port1, port2 } = new MessageChannel()
      // Even a self-contained page may have a form. Only report the first
      // real text edit. Field identities and values stay in this document.
      function textEdited(event) {
        if (!event.isTrusted || !(event instanceof InputEvent)) return
        removeEventListener("input", textEdited, true)
        port1.postMessage({ textEdited: true })
      }
      addEventListener("input", textEdited, true)
      const links = ${JSON.stringify(page.links?.map(link => link.href) ?? []).replaceAll("<", "\\u003c")}
      const files = ${JSON.stringify(images?.names ?? []).replaceAll("<", "\\u003c")}
      const directories = ${JSON.stringify(images?.directories ?? []).replaceAll("<", "\\u003c")}
      const templates = ${JSON.stringify(images?.templates ?? []).replaceAll("<", "\\u003c")}
      // A data record may hold a literal path while the page encodes its
      // segments for img.src. Preserve separators, queries and fragments.
      function imageKey(name) {
        const path = name.split(/[?#]/, 1)[0]
        try {
          return path.split("/").map(part =>
            encodeURIComponent(decodeURIComponent(part.replace(/%(?![0-9a-f]{2})/gi, "%25")))
          ).join("/") + name.slice(path.length)
        } catch {
          return name
        }
      }
      const indices = new Map(files.map((name, i) => [imageKey(name), i]))
      const rows = new Map(directories.map((name, i) => [imageKey(name), i + 1]))
      function imageIndex(src) {
        if (!src) return
        let name = src.trim()
        while (name.startsWith("./")) name = name.slice(2)
        if (/^[a-z][a-z0-9+.-]*:/i.test(name)) return
        const key = imageKey(name)
        if (indices.has(key)) return indices.get(key)
        if (rows.size) {
          // Prefer the most specific declared root with a matching suffix.
          const path = key.split(/[?#]/, 1)[0]
          for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
            const row = rows.get(key.slice(0, i + 1))
            if (!row) continue
            const file = indices.get(key.slice(i + 1))
            if (file !== undefined) return row * files.length + file
          }
        }
        for (const [index, [prefix, suffix]] of templates.entries()) {
          if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue
          const token = name.slice(prefix.length, -suffix.length)
          if (token && !/[\\\\/?#:]/.test(token)) return index + ":" + token
        }
      }
      const bindings = new WeakMap()
      const images = new Map()
      let returnLink
      // A script can link to an indexed image without rendering it first.
      // Keep the author's href. Only indices cross the document channel.
      document.addEventListener("click", event => {
        const link = event.target.closest?.("a")
        if (!link || event.defaultPrevented) return
        const href = link.getAttribute("href") ?? link.getAttribute("xlink:href")
        if (!href) return
        const index = Number(link.dataset.projectPage)
        const declared = links[index] === href
        const image = !link.hasAttribute("download") &&
          ["", "_self", "_blank"].includes((link.getAttribute("target") || "").toLowerCase())
          ? imageIndex(href) : undefined
        if (!declared && image === undefined) return
        event.preventDefault()
        if (!event.isTrusted) return
        returnLink = { link, href }
        if (declared && !images.get(image)?.value?.startsWith("data:image/")) port1.postMessage({ link: index })
        else port1.postMessage({ imageLink: image })
      })
      let observer
      if (files.length || templates.length) {
        const prototype = HTMLImageElement.prototype
        const source = Object.getOwnPropertyDescriptor(prototype, "src")
        const decode = prototype.decode
        // Own a detached Image only until the native loader has its bytes.
        // Moving the last card or assigning the same source can rejoin the
        // entry before the end of this turn.
        function release(img, index) {
          const entry = images.get(index)
          if (!entry?.users.delete(img) || entry.users.size) return
          queueMicrotask(() => {
            if (entry.users.size || images.get(index) !== entry) return
            images.delete(index)
            port1.postMessage({ release: index })
          })
        }
        function deliver(img, binding, value) {
          binding.src = value
          if (value === null) {
            img.removeAttribute("src")
            return
          }
          if (img.getAttribute("src") !== value) source.set.call(img, value)
          binding.resume?.()
          if (!img.isConnected) release(img, binding.index)
        }
        function bind(img, index) {
          const previous = bindings.get(img)
          if (previous) {
            bindings.delete(img)
            release(img, previous.index)
            previous.resume?.()
          }
          if (index === undefined) return
          let entry = images.get(index)
          if (!entry) {
            entry = { value: null, users: new Set() }
            images.set(index, entry)
            port1.postMessage(index)
          }
          const binding = { index }
          bindings.set(img, binding)
          entry.users.add(img)
          deliver(img, binding, entry.value)
        }
        function select(img) {
          if (!img.isConnected) return
          const src = img.getAttribute("src")
          const binding = bindings.get(img)
          if (binding && binding.src === src) {
            if (!images.get(binding.index)?.users.has(img)) bind(img, binding.index)
            return
          }
          bind(img, imageIndex(src))
        }
        // This realm belongs to the sandbox. A canvas or preloader can call
        // decode() synchronously after assigning src, without ever inserting
        // the Image. Only indexed project sources wait for the private port.
        Object.defineProperty(prototype, "src", { ...source, set(value) {
          const index = typeof value === "string" ? imageIndex(value) : undefined
          bind(this, index)
          if (index === undefined) source.set.call(this, value)
        } })
        prototype.decode = function() {
          const binding = bindings.get(this)
          if (binding?.src !== null) return decode.call(this)
          binding.ready ??= new Promise(resolve => { binding.resume = resolve })
          return binding.ready.then(() => {
            if (bindings.get(this) !== binding) throw new DOMException("Image source changed", "EncodingError")
            return decode.call(this)
          })
        }
        function visit(nodes, callback) {
          for (const child of nodes) {
            if (child.localName === "img") callback(child)
            else if (child.nodeType === 1) child.querySelectorAll("img").forEach(callback)
          }
        }
        observer = new MutationObserver(records => {
          for (const record of records) {
            if (record.type === "attributes" && record.target.localName === "img") select(record.target)
            visit(record.removedNodes, img => {
              const binding = bindings.get(img)
              if (!img.isConnected && binding?.src) release(img, binding.index)
            })
            visit(record.addedNodes, select)
          }
        })
        observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] })
        for (const img of document.images) select(img)
        port1.addEventListener("message", ({ data }) => {
          const entry = images.get(data.image)
          if (!entry) return
          entry.value = data.value
          for (const img of entry.users) {
            const binding = bindings.get(img)
            if (binding?.index === data.image && img.getAttribute("src") === binding.src) {
              deliver(img, binding, data.value)
            } else {
              bind(img, undefined)
            }
          }
        })
      }
      // In a separate frame process the host message can arrive before
      // this window gains focus. Consume the opener only when both agree.
      function restoreLinkFocus() {
        if (!returnLink?.requested || !document.hasFocus()) return
        const { link, href } = returnLink
        returnLink = undefined
        if (document.activeElement === document.body &&
            link.isConnected && link.ownerDocument === document &&
            (link.getAttribute("href") ?? link.getAttribute("xlink:href")) === href) {
          link.focus({ preventScroll: true, focusVisible: true })
        }
      }
      addEventListener("focus", restoreLinkFocus)
      port1.onmessage = ({ data }) => {
        if (data === "returnToLink" && returnLink) {
          returnLink.requested = true
          restoreLinkFocus()
          return
        }
        if (!Array.isArray(data)) return
        const slots = resourceSlots()
        for (const [index, previous, value] of data) {
          // Removing a card is a local edit, not a navigation of the frame.
          if (!slots[index]?.length) continue
          const field = fields[index]
          let updateStyle
          for (const node of slots[index]) {
            // The running page may already have selected a different image.
            if (field === "sheet") {
              node.textContent = value
              continue
            }
            // Updating the existing attribute keeps its namespace and prefix.
            const attribute = node.getAttributeNode(field)
            if (!attribute) continue
            if (attribute.value === previous) attribute.value = value
            else if (field === "style" && node.style) {
              updateStyle ??= styleChanges(previous, value)
              updateStyle(node.style)
            }
          }
        }
      }
      // Back/forward cache restores this same document without rerunning
      // the bridge. Keep listening through each suspension until final exit.
      addEventListener("pagehide", event => {
        if (event.persisted) return
        observer?.disconnect()
        port1.postMessage("retired")
        port1.close()
      })
      parent.postMessage({ type: "${PROJECT_RESOURCE_PORT}", revision: ${revision} },
        ${JSON.stringify(location.origin)}, [port2])
    })()
  </script>`
  // Install before synchronous page scripts, without moving the doctype,
  // header metadata or any resource whose encoded length can change.
  const start = page.scriptStart
  const markup = literals.map((text, index) => {
    if (start?.literal === index) text = text.slice(0, start.offset) + bridge + text.slice(start.offset)
    const slot = resources[index]
    if (!slot) return text
    return text + (slot.field === "sheet" ? slot.value : escapeAttribute(slot.value))
  }).join("")
  return start ? markup : markup + bridge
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
  markup.images = await projectScriptImages(sources, { directory, path: owner }, dataAttributes, links)
  return { markup, missing }
}
