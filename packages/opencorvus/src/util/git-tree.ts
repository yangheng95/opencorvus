import { GitTimeout, gitProcessArgs } from "./git"
import { Process } from "./process"

export function treeDiffArgs(from: string, to: string) {
  return [
    "--no-replace-objects", "-c", "diff.relative=false", "diff", "--no-ext-diff", "--no-renames",
    "--no-abbrev", "--raw", "--numstat", "-z", from, to, "--", ".",
  ]
}

export type GitTreeEntry = { id: string; mode: string }
export type GitTreeChange = {
  file: string
  before?: GitTreeEntry
  after?: GitTreeEntry
  status: "added" | "deleted" | "modified"
  additions: number
  deletions: number
  binary: boolean
}

// With renames disabled, raw header/path pairs are followed by the same
// ordered queue of numstat records. Only the first two tabs are delimiters.
export function parseTreeDiff(output: string) {
  const invalid = () => new Error("Git returned inconsistent paths, objects or line counts for the saved trees.")
  const fields = output.split("\0")
  if (fields.pop() !== "" || fields.length % 3 !== 0) throw invalid()
  const count = fields.length / 3
  const changes: GitTreeChange[] = []
  for (let i = 0; i < count; i++) {
    const header = fields[2 * i]!
    const file = fields[2 * i + 1]!
    const stat = fields[2 * count + i]!
    const [left, right, before, after, code] = header.slice(1).split(" ")
    const first = stat.indexOf("\t")
    const second = stat.indexOf("\t", first + 1)
    if (
      !header.startsWith(":") || !left || !right || !before || !after || !file ||
      first < 1 || second <= first + 1 || stat.slice(second + 1) !== file
    ) throw invalid()
    const status = code === "A" ? "added" : code === "D" ? "deleted" : code === "M" || code === "T" ? "modified" : undefined
    if (!status || !/^[0-9a-f]{40,64}$/.test(before) || !/^[0-9a-f]{40,64}$/.test(after)) throw invalid()
    if ((left === "000000") !== (status === "added") || (right === "000000") !== (status === "deleted")) throw invalid()
    const binary = stat.startsWith("-\t-\t")
    const additions = binary ? 0 : Number(stat.slice(0, first))
    const deletions = binary ? 0 : Number(stat.slice(first + 1, second))
    if (!Number.isSafeInteger(additions) || additions < 0 || !Number.isSafeInteger(deletions) || deletions < 0) {
      throw invalid()
    }
    changes.push({
      file, status, additions, deletions, binary,
      before: left === "000000" ? undefined : { id: before, mode: left },
      after: right === "000000" ? undefined : { id: after, mode: right },
    })
  }
  return changes
}

type BlobRecord = { size: number; body?: Buffer }

// One supervised process for both phases. A size-only caller closes its
// input after the first flush. Only selected objects enter the second flush.
export async function inspectGitBlobs(input: {
  cwd: string
  env?: Record<string, string>
  prefix?: string[]
  changes: readonly Pick<GitTreeChange, "before" | "after">[]
  contents?: {
    maxBytes: number
    select: (blobs: ReadonlyMap<string, BlobRecord>, available: number) => ReadonlySet<string>
  }
}) {
  const blobs = new Map<string, BlobRecord>()
  const unique = new Set<string>()
  for (const { before, after } of input.changes) {
    if (before) unique.add(before.id)
    if (after) unique.add(after.id)
  }
  const ids = [...unique]
  if (ids.length === 0) return blobs
  const ready = Promise.withResolvers<void>()
  const chunks: Uint8Array[] = []
  let remaining = ids.length
  let infoBytes = 0
  let selected: ReadonlySet<string> = new Set()
  const command = (verb: string, keys: Iterable<string>) =>
    Buffer.from(Array.from(keys, key => `${verb} ${key}\n`).join("") + "flush\n")

  function receiveInfo(chunk: Uint8Array) {
    if (remaining === 0) return
    chunks.push(chunk)
    infoBytes += chunk.byteLength
    for (const byte of chunk) if (byte === 10) remaining--
    if (remaining > 0) return
    const lines = Buffer.concat(chunks).toString("utf8").split("\n")
    chunks.length = 0
    if (lines.pop() !== "" || lines.length !== ids.length) throw new Error("Invalid Git blob inventory")
    for (const [index, id] of ids.entries()) {
      const line = lines[index]!
      const size = Number(line.split(" ")[2])
      if (!Number.isSafeInteger(size) || size < 0 || line !== `${id} blob ${size}`) {
        throw new Error(`Expected a Git blob and its size for ${id}`)
      }
      blobs.set(id, { size })
    }
    // The second phase repeats at most the same headers and one LF per body.
    if (input.contents) selected = input.contents.select(blobs, input.contents.maxBytes - 2 * infoBytes - ids.length)
    ready.resolve()
  }

  async function* requests() {
    yield command("info", ids)
    if (!input.contents) return
    await ready.promise
    if (selected.size) yield command("contents", selected)
  }

  const args = [...(input.prefix ?? []), "--no-replace-objects", "cat-file", "--batch-command", "--buffer"]
  const result = await Process.runHost(gitProcessArgs(args), {
    cwd: input.cwd,
    env: input.env,
    stdin: "pipe",
    input: requests(),
    onStdout: receiveInfo,
    timeoutMs: GitTimeout.default,
    maxOutputBytes: input.contents?.maxBytes ?? (ids.length * 96 + 4096),
  }).finally(() => ready.resolve())
  if (remaining !== 0) throw new Error("Git returned an incomplete blob inventory")
  let offset = infoBytes
  for (const id of selected) {
    const blob = blobs.get(id)!
    const header = result.stdout.indexOf(10, offset)
    const end = header + 1 + blob.size
    if (
      header < 0 || result.stdout.toString("utf8", offset, header) !== `${id} blob ${blob.size}` ||
      result.stdout[end] !== 10
    ) throw new Error(`Git returned an inconsistent blob for ${id}`)
    blob.body = result.stdout.subarray(header + 1, end)
    offset = end + 1
  }
  if (offset !== result.stdout.length) throw new Error("Git returned unexpected blob data")
  return blobs
}
