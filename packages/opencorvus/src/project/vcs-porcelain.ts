import path from "node:path"
import type { GitSourceLinkDiff } from "@/util/git-source-links"

export function toProjectWirePath(file: string) {
  if (process.platform !== "win32" || path.isAbsolute(file)) return file
  const normalized = path.normalize(file)
  if (normalized === ".." || normalized.startsWith("..\\")) return file
  return normalized.replaceAll("\\", "/")
}

export function zeroSeparatedRecords(text: string, label: string): string[] {
  if (text.length === 0) return []
  if (!text.endsWith("\0")) throw new Error(`${label} did not end with a NUL record terminator`)
  return text.slice(0, -1).split("\0")
}

export type StatusRow = {
  record: string
  path: string
  indexStatus: string
  worktreeStatus: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
  conflicted: boolean
}

function fieldAfterSpaces(record: string, count: number, label: string): string {
  let offset = 0
  for (let seen = 0; seen < count; seen++) {
    const next = record.indexOf(" ", offset)
    if (next === -1) throw new Error(`${label} returned a truncated record: ${record}`)
    offset = next + 1
  }
  const value = record.slice(offset)
  if (!value) throw new Error(`${label} returned an empty path: ${record}`)
  return value
}

export async function parsePorcelainV2(
  text: string,
  loadLinks: (paths: Set<string>) => Promise<Map<string, GitSourceLinkDiff>>,
): Promise<{
  branch?: string
  commit?: string
  hasUpstream: boolean
  entries: StatusRow[]
  ahead: number
  behind: number
  staged: number
  modified: number
  untracked: number
  conflicts: number
}> {
  let rawBranch: string | undefined
  let commit: string | undefined
  let hasUpstream = false
  let ahead = 0
  let behind = 0
  let staged = 0
  let modified = 0
  let untracked = 0
  let conflicts = 0
  const entries: StatusRow[] = []
  const changes: { line: string; pathname: string; kind: string; x: string; y: string }[] = []
  const linkPaths = new Set<string>()

  const records = zeroSeparatedRecords(text, "vcs status")
  for (let index = 0; index < records.length; index++) {
    const line = records[index]!
    if (line.startsWith("# ")) {
      if (line.startsWith("# branch.oid ")) {
        const oid = line.slice("# branch.oid ".length).trim()
        if (oid && oid !== "(initial)") commit = oid.slice(0, 7)
      } else if (line.startsWith("# branch.head ")) {
        const head = line.slice("# branch.head ".length).trim()
        if (head && head !== "(detached)") rawBranch = head
      } else if (line.startsWith("# branch.upstream ")) {
        if (line.slice("# branch.upstream ".length).trim()) hasUpstream = true
      } else if (line.startsWith("# branch.ab ")) {
        const match = line.match(/^# branch\.ab \+(\d+) -(\d+)$/)
        if (match) {
          ahead = Number(match[1])
          behind = Number(match[2])
        }
      }
      continue
    }

    const kind = line[0]
    if (kind === "?") {
      changes.push({ line, pathname: fieldAfterSpaces(line, 1, "vcs status"), kind, x: "?", y: "?" })
      untracked++
      continue
    }
    if (kind === "!") continue

    if (kind === "1" || kind === "2" || kind === "u") {
      const x = line[2] ?? "."
      const y = line[3] ?? "."
      if (line[1] !== " " || line[4] !== " ") {
        throw new Error(`vcs status returned an unknown porcelain v2 record: ${line}`)
      }
      const pathname = fieldAfterSpaces(line, kind === "2" ? 9 : kind === "u" ? 10 : 8, "vcs status")
      if (kind === "2") {
        const source = records[++index]
        if (!source) throw new Error("vcs status returned an incomplete rename/copy path pair")
      }
      if (kind !== "u") linkPaths.add(pathname)
      changes.push({ line, pathname, kind, x, y })
      continue
    }

    throw new Error("vcs status returned an unknown porcelain v2 record: " + line)
  }

  const links = await loadLinks(linkPaths)
  for (const { kind, pathname, x, y: original, line } of changes) {
    let y = original
    if (kind === "u") {
      conflicts++
    } else {
      const link = links.get(pathname)
      if (link && x !== "?" && y !== "R" && y !== "C") y = link.changed ? link.code : "."
    }
    const isStaged = kind !== "u" && kind !== "?" && x !== "."
    if (isStaged) staged++
    if (y !== "." && y !== "?") modified++
    if (x !== "." || y !== ".") entries.push({
      record: line, path: toProjectWirePath(pathname), indexStatus: x, worktreeStatus: y,
      staged: isStaged, unstaged: kind === "u" || y !== ".",
      untracked: kind === "?", conflicted: kind === "u",
    })
  }

  return {
    branch: rawBranch,
    entries,
    commit,
    hasUpstream,
    ahead,
    behind,
    staged,
    modified,
    untracked,
    conflicts,
  }
}
