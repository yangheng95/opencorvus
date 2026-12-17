import type { AnyNode, CallExpression, Expression } from "acorn"
import { decodeMarkdownFilePath, projectWebResource } from "./server-path"
import { IMAGE_EXTENSIONS, normalizedExtension } from "./file-extension"

export type ModuleEntry = { src: string } | { source: string }
export type ProjectScript = { source: string; sourceType: "script" | "module" | "json" }
export type ProjectLink = { href: string; path: string; fragment: string }
export type ScriptImageKey = number | string
export type ScriptImages = {
  names: string[]
  directories: string[]
  templates: [string, string][]
  resolve: (index: ScriptImageKey) => ReturnType<typeof projectWebResource>
}

// A template can supply only part of the final filename. Its directory,
// extension and URL suffix belong to the script, never to the selection.
function templateImage(index: string, templates: [string, string][], document: { directory: string; path: string }) {
  const match = /^(0|[1-9]\d*):([^/\\?#:]+)$/.exec(index)
  const template = match && templates[Number(match[1])]
  if (!template) return
  try {
    const segment = decodeMarkdownFilePath(match[2]!)
    if (!segment.trim() || segment === "." || segment === ".." || /[\\/:\u0000-\u001f]/.test(segment)) return
    const file = projectWebResource(template[0] + match[2] + template[1], document)
    if (file && IMAGE_EXTENSIONS.has(normalizedExtension(file.path))) return file
  } catch {
    // Invalid URL escapes or an out-of-project selection cannot be bound.
  }
}

// A script can construct a filesystem name and only then encode its path
// segments. Keep URL queries and SVG fragments on an existing image URL.
function declaredImageName(value: string) {
  const delimiter = value.search(/[?#]/)
  if (delimiter < 0 || IMAGE_EXTENSIONS.has(normalizedExtension(value.slice(0, delimiter))) ||
      !IMAGE_EXTENSIONS.has(normalizedExtension(value))) return value
  return value.replace(/[?#]/g, part => encodeURIComponent(part))
}

// In a slash-joined array only the leading literal segments are fixed.
// Keep the dynamic tail on the same declared-name index as other galleries.
function joinedImageDirectory(node: CallExpression, parent?: AnyNode) {
  const { callee, arguments: args } = node
  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier" ||
      callee.property.name !== "join" || args[0]?.type !== "Literal" || args[0].value !== "/") return
  const target = callee.object
  const segments = target.type === "CallExpression" && target.callee.type === "MemberExpression" &&
    !target.callee.computed && target.callee.property.type === "Identifier" && target.callee.property.name === "map" &&
    target.arguments[0]?.type === "Identifier" && target.arguments[0].name === "encodeURIComponent"
    ? target.callee.object : undefined
  const array = segments ?? target
  if (array.type !== "ArrayExpression") return
  let root = ""
  if (parent?.type === "BinaryExpression" && parent.operator === "+" && parent.right === node) {
    if (parent.left.type !== "Literal" || typeof parent.left.value !== "string" || !parent.left.value.endsWith("/")) return
    root = parent.left.value
  }
  for (let i = 0; i < array.elements.length - 1; i++) {
    const part = array.elements[i]
    if (part?.type !== "Literal" || typeof part.value !== "string") break
    if (!part.value.isWellFormed()) return
    root += (segments ? encodeURIComponent(part.value) : part.value) + "/"
  }
  return root
}

/** An image assigned through the DOM resolves from the page, even in an
 * external script. Index possible names only. The page chooses what to load. */
export async function projectScriptImages(
  scripts: ProjectScript[],
  document: { directory: string; path: string },
  attributes?: ReadonlyMap<string, ReadonlySet<string>>,
  links: readonly ProjectLink[] = [],
): Promise<ScriptImages | undefined> {
  const entries = new Map<string, { path: string; fragment: string }>()
  const folders = new Set<string>()
  const patterns = new Map<string, [string, string]>()
  if (!scripts.some(script => script.sourceType !== "json")) return
  // A gallery can assign a link's authored href to an image without ever
  // repeating it as a script literal. Reuse the document's resolved targets.
  for (const { href, path, fragment } of links) {
    if (IMAGE_EXTENSIONS.has(normalizedExtension(path))) {
      entries.set(href.trim().replace(/^(?:\.\/)+/, ""), { path, fragment })
    }
  }
  const [{ parse }, { ancestor }] = await Promise.all([import("acorn"), import("acorn-walk")])
  function datasetValues(value: Expression) {
    if (!attributes?.size || value.type !== "MemberExpression" ||
        value.object.type !== "MemberExpression" || value.object.computed ||
        value.object.property.type !== "Identifier" || value.object.property.name !== "dataset") return
    const key = !value.computed && value.property.type === "Identifier" ? value.property.name
      : value.computed && value.property.type === "Literal" ? value.property.value : undefined
    if (typeof key === "string") return attributes.get("data-" + key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase()))
  }
  // Enumerate only strings already fixed by the source. The frame selects
  // an exact image index and never supplies a directory over the channel.
  function collectAlternatives(prefix: string, value: Expression, suffix: string) {
    const values = datasetValues(value)
    if (values && (!prefix || prefix.endsWith("/")) && suffix.startsWith("/")) {
      for (const segment of values) {
        if (!segment.trim() || segment === "." || segment === ".." || /[\\/%?#:\0]/.test(segment)) continue
        collect(prefix + segment + suffix)
      }
      return
    }
    const choices = value.type === "ConditionalExpression" ? [value.consequent, value.alternate] : [value]
    const literals = choices.map(choice => choice.type === "Literal" ? choice.value
      : choice.type === "TemplateLiteral" && !choice.expressions.length ? choice.quasis[0]!.value.cooked : undefined)
    if (literals.every(item => typeof item === "string")) {
      for (const item of literals) collect(prefix + item + suffix)
    }
  }
  const pendingDirectories = new Map<object, [string, string]>()
  function collectTemplate(start: unknown, slot: Expression, end: unknown) {
    if (typeof start !== "string" || typeof end !== "string") return
    // A complete filename in the final expression uses the same declared
    // directory/name index as string concatenation. Quasis aren't Literals.
    if (start.endsWith("/") && end === "") return collect(start)
    const prefix = start.trimStart().replace(/^(?:\.\/)+/, "")
    const suffix = declaredImageName(end.trimEnd())
    const tail = suffix.split(/[?#]/, 1)[0]!
    const dot = tail.lastIndexOf(".")
    if (dot < 0 || !IMAGE_EXTENSIONS.has(tail.slice(dot + 1).toLowerCase()) ||
        /[?#]/.test(prefix)) return
    if (/[\\/]/.test(tail)) {
      if (slot.type === "Identifier") pendingDirectories.set(slot, [prefix, suffix])
      else collectAlternatives(prefix, slot, suffix)
      return
    }
    try {
      if (!projectWebResource(prefix + suffix, document)) return
      const template: [string, string] = [prefix, suffix]
      patterns.set(JSON.stringify(template), template)
    } catch {
      // A template can also describe a URL outside this project.
    }
  }
  function collect(value: unknown, allowDirectory = true) {
    if (typeof value !== "string") return
    const name = declaredImageName(value.trim().replace(/^(?:\.\/)+/, ""))
    if (entries.has(name) || !/[.%/]/.test(value)) return
    try {
      const resource = projectWebResource(name, document)
      if (!resource) return
      const extension = normalizedExtension(resource.path)
      if (!name.endsWith("/") && IMAGE_EXTENSIONS.has(extension)) entries.set(name, resource)
      else if (allowDirectory && value.includes("/") && !/[?#]/.test(name) && (!extension || name.endsWith("/"))) {
        folders.add(name.endsWith("/") ? name : name + "/")
      }
    } catch {
      // A string in a script need not be a valid project reference.
    }
  }
  const indexedAttributes = new Set<ReadonlySet<string>>()
  for (const { source, sourceType } of scripts) {
    try {
      if (sourceType === "json") {
        // A data block supplies values to the page, not executable JavaScript.
        // Traverse iteratively so deeply nested records cannot exhaust the stack.
        const pending: unknown[] = [JSON.parse(source)]
        while (pending.length) {
          const value = pending.pop()
          if (typeof value === "string") collect(value)
          else if (value && typeof value === "object") {
            for (const child of Object.values(value)) pending.push(child)
          }
        }
        continue
      }
      pendingDirectories.clear()
      const tree = parse(source, { ecmaVersion: "latest", sourceType, ranges: true })
      ancestor(tree, {
        Literal(node) { collect(node.value) },
        CallExpression(node, _, parents) {
          collect(joinedImageDirectory(node, parents.at(-2)))
        },
        MemberExpression(node) {
          // A full relative image path can be used directly or under a
          // declared gallery root. Only script literals can add roots.
          const values = datasetValues(node)
          if (!values || indexedAttributes.has(values)) return
          indexedAttributes.add(values)
          for (const value of values) collect(value, false)
        },
        TemplateLiteral(node) {
          if (!node.expressions.length) collect(node.quasis[0]!.value.cooked)
          if (node.expressions.length === 1) {
            collectTemplate(node.quasis[0]!.value.cooked, node.expressions[0]!, node.quasis[1]!.value.cooked)
          }
        },
        BinaryExpression(node) {
          if (node.operator === "+" && node.right.type === "Literal" &&
              node.left.type === "BinaryExpression" && node.left.operator === "+" && node.left.left.type === "Literal") {
            collectTemplate(node.left.left.value, node.left.right, node.right.value)
          }
        },
      })
      if (!pendingDirectories.size) continue
      const { analyze } = await import("eslint-scope")
      const { scopes } = analyze(tree as Parameters<typeof analyze>[0], { ecmaVersion: 2026, sourceType })
      for (const scope of scopes) {
        for (const ref of scope.references) {
          const pattern = pendingDirectories.get(ref.identifier)
          if (!pattern || ref.resolved?.defs.length !== 1) continue
          const [definition] = ref.resolved.defs
          if (definition?.type !== "Variable" || definition.parent.kind !== "const" ||
            definition.node.id.type !== "Identifier" || !definition.node.init) continue
          collectAlternatives(pattern[0], definition.node.init as Expression, pattern[1])
        }
      }
    } catch (cause) {
      // Leave script syntax and execution to the browser.
      if (!(cause instanceof SyntaxError || cause instanceof RangeError)) throw cause
    }
  }
  if (!entries.size && !patterns.size) return
  const names = [...entries.keys()].sort()
  const directories = [...folders].sort()
  const templates = [...patterns.keys()].sort().map(key => patterns.get(key)!)
  // Row zero is an exact reference. Other rows prefix a declared child
  // path on demand. Parent traversal belongs only to exact references.
  return {
    names, directories, templates,
    resolve(index) {
      if (typeof index === "string") return templateImage(index, templates, document)
      if (!names.length || !Number.isSafeInteger(index) || index < 0) return
      const name = names[index % names.length]!
      if (index < names.length) return entries.get(name)
      const directory = directories[Math.floor(index / names.length) - 1]
      if (!directory || name.split(/[?#]/, 1)[0]!.split("/").some(part => decodeMarkdownFilePath(part) === "..")) return
      return projectWebResource(directory + name, document)
    },
  }
}

/** Link one document's module graph. The host reads source, only the browser executes it. */
export async function projectModules(
  entries: ModuleEntry[],
  document: { directory: string; path: string },
  read: (path: string) => Promise<string>,
) {
  const { init, parse } = await import("es-module-lexer/js")
  await init()
  const ids = new Map<string, string>()
  const pending: { id: string; path: string }[] = []
  const modules = new Map<string, string>()
  const images = new Map<string, ReturnType<typeof projectWebResource>>()
  const failures = new Map<string, unknown>()

  function register(reference: string, owner: string, kind: "script" | "image" = "script") {
    let resource: ReturnType<typeof projectWebResource>
    try {
      resource = projectWebResource(reference, { directory: document.directory, path: owner })
    } catch (cause) {
      if (kind === "image" && !IMAGE_EXTENSIONS.has(normalizedExtension(reference.split(/[?#]/, 1)[0]))) return
      failures.set(reference, cause)
      const id = "@opencorvus/preview/invalid-" + kind
      if (kind === "image") images.set(id, undefined)
      return id
    }
    if (!resource) return
    const { path } = resource
    if (kind === "image" && !IMAGE_EXTENSIONS.has(normalizedExtension(path))) return
    // Script variants have distinct module identities. Images share the
    // file bytes even across cache-busting queries, but keep SVG fragments.
    const suffix = kind === "image" ? resource.fragment : reference.trim().match(/[?#].*$/)?.[0] ?? ""
    const key = kind + "\0" + path + "\0" + suffix
    const existing = ids.get(key)
    if (existing) return existing
    const id = "@opencorvus/preview/" + ids.size
    ids.set(key, id)
    if (kind === "image") images.set(id, resource)
    else pending.push({ id, path })
    return id
  }

  async function link(source: string, path: string) {
    const imports = parse(source, path)[0]
    const spans: { start: number; end: number; value: string }[] = []
    if (imports.some(item => item.type === "import-meta")) {
      const { moduleImageReferences } = await import("./module-image-references")
      for (const ref of moduleImageReferences(source)) {
        const id = register(ref.url, path, "image")
        if (id) spans.push({ start: ref.start, end: ref.end, value: `import.meta.resolve(${JSON.stringify(id)})` })
      }
    }
    for (const item of imports) {
      if (item.type === "import-meta" || (item.type === "dynamic" && item.glob)) continue
      const name = item.specifier
      if (!name || !(name.startsWith("./") || name.startsWith("../"))) continue
      const id = register(name, path)
      if (!id) continue
      // Dynamic spans include quotes. Static imports and re-exports exclude them.
      spans.push({ start: item.start, end: item.end, value: item.type === "dynamic" ? JSON.stringify(id) : id })
    }
    if (!spans.length) return source
    const parts: string[] = []
    let offset = 0
    for (const span of spans.sort((a, b) => a.start - b.start)) {
      parts.push(source.slice(offset, span.start), span.value)
      offset = span.end
    }
    parts.push(source.slice(offset))
    return parts.join("")
  }

  const roots: (string | undefined)[] = []
  for (const entry of entries) {
    try {
      roots.push("src" in entry ? register(entry.src, document.path) : await link(entry.source, document.path))
    } catch (cause) {
      failures.set(document.path, cause)
      roots.push(undefined)
    }
  }

  // Register before descending so cyclic imports share an ID. Process results
  // in declaration order so read timing cannot change the generated document.
  for (let cursor = 0; cursor < pending.length;) {
    const batch = pending.slice(cursor)
    cursor += batch.length
    const files = await Promise.allSettled(batch.map(({ path }) => read(path)))
    for (const [index, file] of files.entries()) {
      const { id, path } = batch[index]!
      if (file.status === "rejected") {
        failures.set(path, file.reason)
        continue
      }
      try {
        modules.set(id, await link(file.value, path))
      } catch (cause) {
        failures.set(path, cause)
      }
    }
  }
  return { roots, modules, images, failures }
}
