import { projectWebResource } from "./server-path"
import { IMAGE_EXTENSIONS, normalizedExtension } from "./file-extension"

export type ModuleEntry = { src: string } | { source: string }
export type ProjectScript = { source: string; sourceType: "script" | "module" }
export type ScriptImages = {
  names: string[]
  directories: string[]
  resolve: (index: number) => ReturnType<typeof projectWebResource>
}

/** An image assigned through the DOM resolves from the page, even in an
 * external script. Index possible names only. The page chooses what to load. */
export async function projectScriptImages(scripts: ProjectScript[], document: { directory: string; path: string }): Promise<ScriptImages | undefined> {
  const entries = new Map<string, { path: string; fragment: string }>()
  const folders = new Set<string>()
  if (!scripts.length) return
  const [{ parse }, { simple }] = await Promise.all([import("acorn"), import("acorn-walk")])
  function collect(value: unknown) {
    if (typeof value !== "string") return
    const name = value.trim().replace(/^(?:\.\/)+/, "")
    if (entries.has(name) || !/[.%/]/.test(value)) return
    try {
      const resource = projectWebResource(name, document)
      if (!resource) return
      const extension = normalizedExtension(resource.path)
      if (!name.endsWith("/") && IMAGE_EXTENSIONS.has(extension)) entries.set(name, resource)
      else if (value.includes("/") && !/[?#]/.test(name) && (!extension || name.endsWith("/"))) {
        folders.add(name.endsWith("/") ? name : name + "/")
      }
    } catch {
      // A string in a script need not be a valid project reference.
    }
  }
  for (const { source, sourceType } of scripts) {
    try {
      simple(parse(source, { ecmaVersion: "latest", sourceType }), {
        Literal(node) { collect(node.value) },
        TemplateLiteral(node) { if (!node.expressions.length) collect(node.quasis[0]!.value.cooked) },
      })
    } catch (cause) {
      // Leave script syntax and execution to the browser.
      if (!(cause instanceof SyntaxError || cause instanceof RangeError)) throw cause
    }
  }
  if (!entries.size) return
  const names = [...entries.keys()].sort()
  const directories = [...folders].sort()
  // Row zero is an exact reference. Other rows pair a declared directory
  // with one bare filename. Never expand the directory × filename product.
  return {
    names, directories,
    resolve(index) {
      if (!Number.isSafeInteger(index) || index < 0) return
      const name = names[index % names.length]!
      if (index < names.length) return entries.get(name)
      const directory = directories[Math.floor(index / names.length) - 1]
      if (!directory || name.split(/[?#]/, 1)[0]!.includes("/")) return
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
