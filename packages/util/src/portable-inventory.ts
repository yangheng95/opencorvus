type Entry = { identity: string; kind: "file" | "directory" }

/** Register canonical relative paths, including every spelling of a directory prefix. */
export class PortableInventory {
  private readonly entries = new Map<string, Entry>()

  constructor(reserved: readonly string[] = []) {
    for (const name of reserved) this.add(name)
  }

  add(path: string) {
    const segments = path.split("/")
    for (let index = 0; index < segments.length; index++) {
      const identity = segments.slice(0, index + 1).join("/")
      const kind = index === segments.length - 1 ? "file" : "directory"
      const key = identity.toLowerCase()
      const prior = this.entries.get(key)
      if (prior) {
        if (prior.kind !== kind || prior.identity !== identity || kind === "file") {
          return { identity, kind, prior }
        }
      } else {
        this.entries.set(key, { identity, kind })
      }
    }
  }
}
