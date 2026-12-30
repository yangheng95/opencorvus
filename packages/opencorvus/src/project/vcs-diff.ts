import { toProjectWirePath, zeroSeparatedRecords } from "./vcs-porcelain"
import z from "zod"
import path from "path"
import fs from "node:fs/promises"
import { hostGit as git, type GitResult } from "@/util/git"
import { joinAll } from "@/util/queue"
import { gitSourceSnapshot } from "@/util/git-source-paths"
import { gitSourceEntryGit, gitSourceRunner } from "@/util/git-source-stage"
import { Global } from "@/global"
import { removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import { gitSourceLinkDiffs, type GitSourceLinkDiff } from "@/util/git-source-links"
import { NamedError } from "@opencorvus-ai/util/error"

// Cap below INT_MAX/2 so git's xdiff (ctxlen * 2 on 32-bit LLP64 long) never
// overflows signed int and fails to merge multi-hunk diffs into one full-file hunk.
const PATCH_CONTEXT_LINES = 100_000_000
export const MAX_PATCH_BYTES = 10_000_000
const MAX_TOTAL_PATCH_BYTES = 10_000_000
export const PATCH_LOAD_CONCURRENCY = 8

export const VcsPrerequisiteError = NamedError.create(
  "VcsPrerequisiteError",
  z.object({
    reason: z.enum([
      "not_git",
      "unborn_head",
      "origin_head_missing",
      "merge_base_missing",
      "branch_missing",
      "branch_switch_failed",
      "local_changes_conflict",
      "branch_changed",
      "nothing_to_commit",
      "no_remote",
      "invalid_path",
      "invalid_branch",
      "invalid_stash",
      "git_operation_failed",
    ]),
    message: z.string(),
    blockingPaths: z.array(z.string()).optional(),
  }),
)

export const FileDiff = z
  .object({
    file: z.string(),
    patch: z.string().optional(),
    patchTruncated: z.boolean().optional(),
    additions: z.number(),
    deletions: z.number(),
    status: z.enum(["added", "deleted", "modified"]).optional(),
  })
  .meta({
    ref: "VcsFileDiff",
  })
export type FileDiff = z.infer<typeof FileDiff>

export type DiffOptions = {
  readonly context?: number
  readonly patch?: boolean
}

type DiffItem = {
  readonly file: string
  readonly status: "added" | "deleted" | "modified"
  readonly code: string
}

export type PhysicalFileDiff = FileDiff & Pick<DiffItem, "status">

type DiffStat = {
  readonly additions: number
  readonly deletions: number
  readonly binary: boolean
}

function patchContext(options?: DiffOptions) {
  return String(Math.min(options?.context ?? PATCH_CONTEXT_LINES, PATCH_CONTEXT_LINES))
}

function parseStatusCode(code: string): DiffItem["status"] {
  if (!/^[ADMUTXB]$/.test(code)) throw new Error(`vcs diff name-status returned unknown status ${code}`)
  if (code.startsWith("A")) return "added"
  if (code.startsWith("D")) return "deleted"
  return "modified"
}

function parseNameStatus(text: string): DiffItem[] {
  const records = zeroSeparatedRecords(text, "vcs diff name-status")
  if (records.length % 2 !== 0) throw new Error("vcs diff name-status returned an incomplete status/path pair")
  const result: DiffItem[] = []
  for (let index = 0; index < records.length; index += 2) {
    const code = records[index]
    const file = records[index + 1]
    if (!code || !file) throw new Error("vcs diff name-status returned an empty status or path")
    if (code.startsWith("R") || code.startsWith("C")) {
      throw new Error(`vcs diff name-status returned unexpected rename/copy status ${code}`)
    }
    result.push({ file: toProjectWirePath(file), code, status: parseStatusCode(code) })
  }
  return result
}

export function parseNumstat(text: string) {
  const stats = new Map<string, DiffStat>()
  const records = zeroSeparatedRecords(text, "vcs diff numstat")
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!
    const firstSeparator = record.indexOf("\t")
    const secondSeparator = firstSeparator === -1 ? -1 : record.indexOf("\t", firstSeparator + 1)
    if (firstSeparator <= 0 || secondSeparator <= firstSeparator + 1) {
      throw new Error("vcs diff numstat returned a malformed record")
    }
    const rawAdditions = record.slice(0, firstSeparator)
    const rawDeletions = record.slice(firstSeparator + 1, secondSeparator)
    let file = record.slice(secondSeparator + 1)
    if (!file) {
      const source = records[++index]
      const destination = records[++index]
      if (!source || !destination) throw new Error("vcs diff numstat returned an incomplete source/destination pair")
      file = destination === "/dev/null" ? source : destination
    }
    const binary = rawAdditions === "-" && rawDeletions === "-"
    const additions = Number.parseInt(rawAdditions, 10)
    const deletions = Number.parseInt(rawDeletions, 10)
    if (!binary && (!Number.isFinite(additions) || !Number.isFinite(deletions))) {
      throw new Error(`vcs diff numstat returned invalid counts for ${file}`)
    }
    stats.set(toProjectWirePath(file), {
      additions: binary ? 0 : additions,
      deletions: binary ? 0 : deletions,
      binary,
    })
  }
  return stats
}

function mergeDiffItems(...lists: DiffItem[][]) {
  const out = new Map<string, DiffItem>()
  for (const item of lists.flat()) {
    if (!out.has(item.file)) out.set(item.file, item)
  }
  return [...out.values()].toSorted((a, b) => a.file.localeCompare(b.file))
}

export async function gitText(command: Promise<GitResult>, label: string) {
  const result = await command
  if (result.exitCode === 0) return result.text()
  const stderr = result.stderr.toString().trim()
  throw new Error(`${label} failed${stderr ? `: ${stderr}` : ""}`)
}

async function gitDiffText(command: Promise<GitResult>, label: string) {
  const result = await command
  if (result.exitCode === 0) return result.text()
  if (result.exitCode === 1 && result.stdout.length > 0 && result.stderr.length === 0) return result.text()
  const stderr = result.stderr.toString().trim()
  throw new Error(`${label} failed${stderr ? `: ${stderr}` : ` with exit code ${result.exitCode}`}`)
}

export async function hasHead(cwd: string) {
  const result = await git(["rev-parse", "--verify", "--quiet", "HEAD"], { cwd, timeoutProfile: "fast" })
  if (result.exitCode === 0) return true
  if (result.exitCode === 1 && result.stderr.length === 0 && result.stdout.length === 0) return false
  const stderr = result.stderr.toString().trim()
  throw new Error(`vcs resolve HEAD failed${stderr ? `: ${stderr}` : ` with exit code ${result.exitCode}`}`)
}

const WINDOWS_RESERVED_DEVICE_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

function isWindowsReservedDevicePath(file: string): boolean {
  if (process.platform !== "win32") return false
  return file.split("/").some((segment) => WINDOWS_RESERVED_DEVICE_SEGMENT.test(segment))
}

async function untrackedEntryDiff(cwd: string, file: string) {
  if (isWindowsReservedDevicePath(file)) {
    throw new VcsPrerequisiteError({
      reason: "invalid_path",
      blockingPaths: [file],
      message: `Untracked file uses a Windows-reserved device name that Git cannot diff: ${file}`,
    })
  }
  const absolute = path.join(cwd, file)
  let entry
  try {
    entry = await fs.lstat(absolute)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null | undefined)?.code
    if (code === "ENOENT" || code === "ENOTDIR") return { vanished: true as const }
    if (code === "EINVAL" || code === "EACCES" || code === "EPERM") {
      throw new VcsPrerequisiteError({
        reason: "invalid_path",
        blockingPaths: [file],
        message: `Untracked file cannot be inspected for Git diff (${code}): ${file}`,
      })
    }
    throw error
  }
  if (entry.isDirectory() && !entry.isSymbolicLink()) {
    return { vanished: false as const, stat: { additions: 0, deletions: 0, binary: true } satisfies DiffStat, patch: undefined }
  }
  return undefined
}

async function statUntracked(cwd: string, file: string): Promise<DiffStat> {
  const stats = parseNumstat(
    await gitDiffText(
      gitSourceEntryGit(
        [
          "-c",
          "core.autocrlf=false",
          "diff",
          "--no-ext-diff",
          "--no-renames",
          "--numstat",
          "-z",
          "--no-index",
          "--",
          "/dev/null",
          file,
        ],
        {
          cwd,
          timeoutProfile: "default",
        },
      ),
      "vcs diff untracked numstat",
    ),
  )
  const stat = stats.get(file)
  if (!stat) throw new Error(`vcs diff untracked numstat omitted ${file}`)
  return stat
}

async function patchUntracked(cwd: string, file: string, options?: DiffOptions) {
  const patch = await gitDiffText(
    gitSourceEntryGit(
      [
        "-c",
        "core.autocrlf=false",
        "diff",
        "--no-ext-diff",
        "--no-renames",
        `--unified=${patchContext(options)}`,
        "--no-index",
        "--",
        "/dev/null",
        file,
      ],
      {
        cwd,
        timeoutProfile: "default",
      },
    ),
    "vcs diff untracked patch",
  )
  return patch
}

async function hasLocalBranch(cwd: string, name: string): Promise<boolean> {
  const result = await git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`], {
    cwd,
    timeoutProfile: "fast",
  })
  if (result.exitCode === 0) return true
  if (result.exitCode === 1 && result.stderr.length === 0 && result.stdout.length === 0) return false
  const stderr = result.stderr.toString().trim()
  throw new Error(`vcs resolve local branch ${name} failed${stderr ? `: ${stderr}` : ` with exit code ${result.exitCode}`}`)
}

async function localDefaultBranchRef(cwd: string): Promise<string | undefined> {
  const configured = await git(["config", "--local", "--get", "init.defaultBranch"], {
    cwd,
    timeoutProfile: "fast",
  })
  if (configured.exitCode === 0) {
    const name = configured.text().trim()
    if (name && (await hasLocalBranch(cwd, name))) return name
  } else if (!(configured.exitCode === 1 && configured.stderr.length === 0 && configured.stdout.length === 0)) {
    const stderr = configured.stderr.toString().trim()
    throw new Error(`vcs read init.defaultBranch failed${stderr ? `: ${stderr}` : ` with exit code ${configured.exitCode}`}`)
  }

  const candidates = ["main", "master"] as const
  const matches: string[] = []
  for (const name of candidates) {
    if (await hasLocalBranch(cwd, name)) matches.push(name)
  }
  return matches.length === 1 ? matches[0] : undefined
}

export async function defaultBranchRef(cwd: string): Promise<string> {
  const result = await git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
    cwd,
    timeoutProfile: "fast",
  })
  if (result.exitCode === 1 && result.stderr.length === 0 && result.stdout.length === 0) {
    const localDefault = await localDefaultBranchRef(cwd)
    if (localDefault) return localDefault
    throw new VcsPrerequisiteError({
      reason: "origin_head_missing",
      message: "vcs branch diff requires refs/remotes/origin/HEAD or an unambiguous local default branch",
    })
  }
  const ref = (await gitText(Promise.resolve(result), "vcs resolve origin HEAD")).trim()
  if (!ref) throw new Error("vcs resolve origin HEAD returned an empty ref")
  return ref
}

export async function mergeBase(cwd: string, ref: string, head = "HEAD"): Promise<string> {
  const result = await git(["merge-base", head, ref], { cwd, timeoutProfile: "fast" })
  if (result.exitCode === 1 && result.stderr.length === 0 && result.stdout.length === 0) {
    throw new VcsPrerequisiteError({
      reason: "merge_base_missing",
      message: `vcs branch diff has no merge base between HEAD and ${ref}`,
    })
  }
  const base = (await gitText(Promise.resolve(result), "vcs merge-base")).trim()
  if (!base) throw new Error(`vcs merge-base returned an empty ref for ${ref}`)
  return base
}

async function emptyTree(cwd: string): Promise<string> {
  // mktree reads EOF from the ignored stdin and returns the repository's own object-format empty-tree ID.
  const tree = (await gitText(git(["mktree"], { cwd, timeoutProfile: "fast" }), "vcs create empty tree")).trim()
  if (!tree) throw new Error("vcs create empty tree returned an empty object ID")
  return tree
}

export async function diffAgainstRef(
  cwd: string,
  ref: string,
  options?: DiffOptions,
  cached = false,
): Promise<PhysicalFileDiff[]> {
  const base = cached ? ["--cached"] : ref === "index" ? [] : [ref]
  const [nameStatus, numstat, source] = await Promise.all([
    gitText(
      gitSourceEntryGit(["diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", ...base, "--", "."], {
        cwd,
        timeoutProfile: "default",
      }),
      "vcs diff name-status",
    ),
    gitText(
      gitSourceEntryGit(["diff", "--no-ext-diff", "--no-renames", "--numstat", "-z", ...base, "--", "."], {
        cwd,
        timeoutProfile: "default",
      }),
      "vcs diff numstat",
    ),
    cached ? undefined : gitSourceSnapshot(cwd),
  ])
  const links = source
    ? await gitSourceLinkDiffs({ cwd, timeoutProfile: "default" }, ref, options?.context, { source })
    : new Map<string, GitSourceLinkDiff>()
  const tracked = parseNameStatus(nameStatus).filter((item) => !links.has(item.file))
  const untracked = new Set(source?.untracked)
  const replacements = new Set<string>()
  if (!cached && ref !== "index") {
    for (const item of tracked) {
      if (item.code === "D" && untracked.delete(item.file)) replacements.add(item.file)
    }
  }
  const items = mergeDiffItems(
    tracked,
    [...untracked].filter((file) => !links.has(file)).map((file) => ({ file, code: "??", status: "added" as const })),
    [...links]
      .filter(([, link]) => link.changed)
      .map(([file, link]) => ({ file, code: link.code, status: link.status })),
  )
  const stats = parseNumstat(numstat)
  if (!replacements.size) return diffFiles(cwd, items, stats, base, options, links)

  // A staged deletion hides the physical replacement from Git. Seed only a
  // private index with the requested tree so Git can compare that entry directly.
  const directory = await Global.createTemporaryDirectory("git-diff-")
  try {
    const run = gitSourceRunner({ cwd, run: gitSourceEntryGit, timeoutProfile: "default" }, path.join(directory, "index"))
    await gitText(run(["read-tree", ref]), "vcs prepare replacement comparison")
    return await diffFiles(cwd, items, stats, base, options, links, { files: replacements, run })
  } finally {
    await removeManagedDirectoryTree(directory)
  }
}

async function diffReplacement(
  run: ReturnType<typeof gitSourceRunner>,
  file: string,
  options: DiffOptions | undefined,
  includePatch: boolean,
) {
  // One literal path, no renames. Git separates the raw pair and numstat
  // with NULs, then emits one extra NUL before the optional patch.
  const output = await gitText(run([
    "--no-optional-locks", "diff", "--no-ext-diff", "--no-renames", "--raw", "--numstat", "-z",
    ...(includePatch ? ["--patch", `--unified=${patchContext(options)}`] : []),
    "--", `:(literal)${file}`,
  ]), `vcs diff replacement for ${file}`)
  if (!output) return
  const split = output.indexOf("\0\0")
  const metadata = split < 0 ? output : output.slice(0, split + 1)
  const [raw, pathname, counts] = zeroSeparatedRecords(metadata, "vcs replacement diff")
  const code = raw?.split(" ").at(-1)
  if (!code || pathname !== file || !counts) throw new Error(`Invalid replacement diff for ${file}`)
  const stat = parseNumstat(counts + "\0").get(file)
  if (!stat) throw new Error(`vcs diff replacement numstat omitted ${file}`)
  const rawPatch = stat.binary || split < 0 ? undefined : output.slice(split + 2)
  return { item: { file, code, status: parseStatusCode(code) }, stat, rawPatch }
}

export async function diffWithoutHead(cwd: string, options?: DiffOptions): Promise<PhysicalFileDiff[]> {
  return diffAgainstRef(cwd, await emptyTree(cwd), options)
}

/** Diff two immutable Git tree-ishes (or root commit against the repository empty tree). */
export async function diffRevisions(
  cwd: string,
  base: string | undefined,
  head: string,
  options?: DiffOptions,
): Promise<PhysicalFileDiff[]> {
  const fromRef = base ?? (await emptyTree(cwd))
  const [nameStatus, numstat] = await Promise.all([
    gitText(
      git(["diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", fromRef, head, "--", "."], {
        cwd,
        timeoutProfile: "default",
      }),
      "vcs review diff name-status",
    ),
    gitText(
      git(["diff", "--no-ext-diff", "--no-renames", "--numstat", "-z", fromRef, head, "--", "."], {
        cwd,
        timeoutProfile: "default",
      }),
      "vcs review diff numstat",
    ),
  ])
  const items = mergeDiffItems(parseNameStatus(nameStatus))
  const stats = parseNumstat(numstat)
  const result: PhysicalFileDiff[] = []
  let total = 0
  let aggregateCapped = false

  for (let index = 0; index < items.length; index += PATCH_LOAD_CONCURRENCY) {
    const batch = items.slice(index, index + PATCH_LOAD_CONCURRENCY)
    const loaded = await joinAll(
      batch.map(async (item) => {
        const stat = stats.get(item.file)
        if (!stat) throw new Error(`vcs review diff numstat omitted ${item.file}`)
        if (stat.binary || aggregateCapped || options?.patch === false) return { item, stat, rawPatch: undefined }
        const rawPatch = await gitText(
          git(
            [
              "diff",
              "--no-ext-diff",
              "--no-renames",
              `--unified=${patchContext(options)}`,
              fromRef,
              head,
              "--",
              `:(literal)${item.file}`,
            ],
            { cwd, timeoutProfile: "default" },
          ),
          `vcs review diff patch for ${item.file}`,
        )
        return { item, stat, rawPatch }
      }),
    )

    for (const { item, stat, rawPatch } of loaded) {
      const patchBytes = Buffer.byteLength(rawPatch ?? "")
      const patchTruncated =
        !stat.binary && (aggregateCapped || patchBytes > MAX_PATCH_BYTES || total + patchBytes > MAX_TOTAL_PATCH_BYTES)
      if (!aggregateCapped && rawPatch !== undefined && total + patchBytes > MAX_TOTAL_PATCH_BYTES) {
        aggregateCapped = true
      }
      if (rawPatch !== undefined && !patchTruncated) total += patchBytes
      result.push({
        file: item.file,
        ...(rawPatch !== undefined && !patchTruncated ? { patch: rawPatch } : {}),
        ...(patchTruncated ? { patchTruncated: true } : {}),
        additions: stat.additions,
        deletions: stat.deletions,
        status: item.status,
      })
    }
  }

  return result
}

async function diffFiles(
  cwd: string,
  items: DiffItem[],
  stats: Map<string, DiffStat>,
  base: string[],
  options?: DiffOptions,
  links = new Map<string, GitSourceLinkDiff>(),
  replacements?: { files: ReadonlySet<string>; run: ReturnType<typeof gitSourceRunner> },
): Promise<PhysicalFileDiff[]> {
  const result: PhysicalFileDiff[] = []
  let total = 0
  let aggregateCapped = false

  for (let index = 0; index < items.length; index += PATCH_LOAD_CONCURRENCY) {
    const batch = items.slice(index, index + PATCH_LOAD_CONCURRENCY)
    // The private comparison index must outlive every reader in the batch,
    // including peers of an operation that failed.
    const loaded = await joinAll(
      batch.map(async (item) => {
        if (replacements?.files.has(item.file))
          return diffReplacement(replacements.run, item.file, options, !aggregateCapped && options?.patch !== false)
        const linkEntry = links.get(item.file)
        if (!linkEntry && item.code === "??") {
          const entry = await untrackedEntryDiff(cwd, item.file)
          if (entry?.vanished) return undefined
          try {
            const stat = entry?.stat ?? await statUntracked(cwd, item.file)
            const rawPatch = stat.binary || aggregateCapped || options?.patch === false
              ? undefined
              : await patchUntracked(cwd, item.file, options)
            return { item, stat, rawPatch }
          } catch (error) {
            if (VcsPrerequisiteError.isInstance(error)) throw error
            // Either Git read can race a rename after the initial lstat.
            if ((await untrackedEntryDiff(cwd, item.file))?.vanished) return undefined
            const detail = error instanceof Error ? error.message : String(error)
            throw new VcsPrerequisiteError({
              reason: "git_operation_failed",
              blockingPaths: [item.file],
              message: `Git could not diff untracked file ${item.file}: ${detail}`,
            })
          }
        }
        const stat = linkEntry?.stat ?? stats.get(item.file)
        if (!stat) throw new Error(`vcs diff numstat omitted ${item.file}`)
        if (stat.binary || aggregateCapped || options?.patch === false) return { item, stat, rawPatch: undefined }
        const rawPatch = linkEntry?.patch ?? await gitText(
          gitSourceEntryGit(
            ["diff", "--no-ext-diff", "--no-renames", `--unified=${patchContext(options)}`, ...base, "--", `:(literal)${item.file}`],
            { cwd, timeoutProfile: "default" },
          ),
          `vcs diff patch for ${item.file}`,
        )
        return { item, stat, rawPatch }
      }),
    )

    for (const row of loaded) {
      if (!row) continue
      const { item, stat, rawPatch } = row
      const patchBytes = Buffer.byteLength(rawPatch ?? "")
      const patchTruncated =
        !stat.binary && (aggregateCapped || patchBytes > MAX_PATCH_BYTES || total + patchBytes > MAX_TOTAL_PATCH_BYTES)
      if (!aggregateCapped && rawPatch !== undefined && total + patchBytes > MAX_TOTAL_PATCH_BYTES) {
        aggregateCapped = true
      }
      if (rawPatch !== undefined && !patchTruncated) total += patchBytes
      result.push({
        file: item.file,
        ...(rawPatch !== undefined && !patchTruncated ? { patch: rawPatch } : {}),
        ...(patchTruncated ? { patchTruncated: true } : {}),
        additions: stat.additions,
        deletions: stat.deletions,
        status: item.status,
      })
    }
  }

  return result
}
