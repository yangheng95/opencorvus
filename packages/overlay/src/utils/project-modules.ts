import { projectWebResource } from "./server-path"

export type ModuleEntry = { src: string } | { source: string }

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
  const failures = new Map<string, unknown>()

  function register(reference: string, owner: string) {
    let resource: ReturnType<typeof projectWebResource>
    try {
      resource = projectWebResource(reference, { directory: document.directory, path: owner })
    } catch (cause) {
      failures.set(reference, cause)
      return "@opencorvus/preview/invalid"
    }
    if (!resource) return
    const { path } = resource
    // Query and fragment affect module identity, but never the file read.
    const suffix = reference.trim().match(/[?#].*$/)?.[0] ?? ""
    const key = path + "\0" + suffix
    const existing = ids.get(key)
    if (existing) return existing
    const id = "@opencorvus/preview/" + ids.size
    ids.set(key, id)
    pending.push({ id, path })
    return id
  }

  function link(source: string, path: string) {
    const parts: string[] = []
    let offset = 0
    for (const item of parse(source, path)[0]) {
      if (item.type === "import-meta" || (item.type === "dynamic" && item.glob)) continue
      const name = item.specifier
      if (!name || !(name.startsWith("./") || name.startsWith("../"))) continue
      const id = register(name, path)
      if (!id) continue
      // Dynamic spans include quotes. Static imports and re-exports exclude them.
      parts.push(source.slice(offset, item.start), item.type === "dynamic" ? JSON.stringify(id) : id)
      offset = item.end
    }
    parts.push(source.slice(offset))
    return parts.join("")
  }

  const roots = entries.map(entry => {
    if ("src" in entry) return register(entry.src, document.path)
    try {
      return link(entry.source, document.path)
    } catch (cause) {
      failures.set(document.path, cause)
      return entry.source
    }
  })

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
        modules.set(id, link(file.value, path))
      } catch (cause) {
        failures.set(path, cause)
      }
    }
  }
  return { roots, modules, failures }
}
