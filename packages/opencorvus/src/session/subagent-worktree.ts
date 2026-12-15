import { createHash } from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Bus } from "@/bus"
import { FileTime } from "@/file/time"
import { Global } from "@/global"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Project } from "@/project/project"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { SubagentRuntime, type ManagedSubagentRunSnapshot } from "@/runtime/subagent-runtime"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { FileCheckpoints, type FileCheckpointChange } from "@/snapshot/checkpoint"
import { Filesystem } from "@/util/filesystem"
import { hostGit } from "@/util/git"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Log } from "@/util/log"
import { decodeUtf8Prefix } from "@/util/utf8"

const log = Log.create({ service: "session.subagent-worktree" })

const MAX_WORKTREE_DIFF_PREVIEW_CHARS = 16_000
const MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS = MAX_WORKTREE_DIFF_PREVIEW_CHARS * 8
const MAX_UNTRACKED_FILE_PREVIEW_CHARS = 2_000
const MAX_UNTRACKED_PREVIEW_READ_BYTES = 8 * 1024
const MAX_WORKTREE_STREAM_HASH_BYTES = 16 * 1024 * 1024
const WORKTREE_LARGE_FILE_SAMPLE_BYTES = 64 * 1024
const WORKTREE_HASH_CONCURRENCY = 8
const SHARED_DEPENDENCY_DIRS = ["node_modules", ".venv"] as const

export type SubagentWorktreeState = "active" | "discarded" | "applied"

export interface SessionLocalDelegationMetadata {
  kind?: unknown
  profileID?: unknown
  parentAgent?: unknown
  parentMessageID?: unknown
  parentToolCallID?: unknown
  readOnly?: unknown
  model?: unknown
  forked?: unknown
  worktreeIsolation?: unknown
  worktreeDirectory?: unknown
  baseWorktree?: unknown
  baseHead?: unknown
  worktreeBaselineDigests?: unknown
  worktreeParentBaselineDigests?: unknown
  worktreeState?: unknown
  discardedAt?: unknown
  appliedAt?: unknown
}

export const SubagentWorktreeCommitSchema = z
  .object({
    sha: z.string().min(1),
    subject: z.string(),
  })
  .strict()

export type SubagentWorktreeCommit = z.infer<typeof SubagentWorktreeCommitSchema>

export const SubagentWorktreeSummarySchema = z
  .object({
    isolation: z.literal("worktree"),
    state: z.enum(["active", "discarded", "applied", "missing"]),
    cleaned_up: z.boolean(),
    worktree_path: z.string().nullable(),
    base_worktree: z.string(),
    base_head: z.string().nullable(),
    head: z.string().nullable(),
    branch: z.string().nullable(),
    commits: z.array(SubagentWorktreeCommitSchema),
    changed_files: z.array(z.string()),
    untracked_files: z.array(z.string()),
    has_changes: z.boolean(),
    diff_preview: z.string(),
    base_head_unknown: z.boolean().optional(),
  })
  .strict()

export type SubagentWorktreeSummary = z.infer<typeof SubagentWorktreeSummarySchema>

export interface SubagentCancelReceipt {
  readonly kind: "cancelled"
  readonly session_id: string
  readonly status: ManagedSubagentRunSnapshot["status"]
  readonly cancelled: boolean
  readonly already_settled: boolean
  readonly snapshot: ManagedSubagentRunSnapshot
  readonly worktree?: SubagentWorktreeSummary
}

export interface SubagentDiscardReceipt {
  readonly kind: "discarded"
  readonly session_id: string
  readonly status: ManagedSubagentRunSnapshot["status"]
  readonly had_worktree: boolean
  readonly worktree_cleaned_up: boolean
  readonly worktree_path: string | null
  readonly discarded_commits: readonly SubagentWorktreeCommit[]
  readonly discarded_files: readonly string[]
  readonly snapshot: ManagedSubagentRunSnapshot
}

export interface SubagentApplyConflict {
  readonly path: string
  readonly reason: string
}

export interface SubagentApplyReceipt {
  readonly kind: "applied" | "apply_conflict"
  readonly applied: boolean
  readonly session_id: string
  readonly status: ManagedSubagentRunSnapshot["status"]
  readonly checkpoint_warning?: string
  readonly applied_files: readonly string[]
  readonly deleted_files: readonly string[]
  readonly conflicts: readonly SubagentApplyConflict[]
  readonly worktree_cleaned_up: boolean
  readonly worktree_path: string | null
}

export function readSessionDelegationMetadata(session: Session.Info): SessionLocalDelegationMetadata {
  const rawDelegation =
    session.metadata && typeof session.metadata === "object" && "delegation" in session.metadata
      ? (session.metadata as { delegation?: unknown }).delegation
      : undefined
  return rawDelegation && typeof rawDelegation === "object" ? (rawDelegation as SessionLocalDelegationMetadata) : {}
}

export async function assertOwnedChildSession(
  parentSessionID: string,
  childSessionID: string,
): Promise<{
  child: Session.Info
  delegation: SessionLocalDelegationMetadata
}> {
  const child = await Session.get(childSessionID)
  const delegation = readSessionDelegationMetadata(child)
  if (child.parentID !== parentSessionID) {
    throw new Error(
      `delegate_agent cannot access session '${childSessionID}' because it is not owned by current session '${parentSessionID}'`,
    )
  }
  return { child, delegation }
}

export function assertSubagentWorktreeResumable(
  child: Session.Info,
  delegation: SessionLocalDelegationMetadata,
): string | undefined {
  if (delegation.worktreeIsolation !== true) return undefined
  if (delegation.worktreeState === "discarded") {
    throw new Error(
      `Subagent session '${child.id}' worktree was discarded and cannot be resumed; spawn a new subagent instead.`,
    )
  }
  if (delegation.worktreeState === "applied") {
    throw new Error(
      `Subagent session '${child.id}' worktree was already applied and cleaned up; spawn a new subagent instead.`,
    )
  }
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory.trim() : ""
  if (!worktreeDir) {
    throw new Error(
      `Subagent session '${child.id}' is marked as worktree-isolated but has no recorded worktree directory.`,
    )
  }
  if (!Project.samePath(child.directory, worktreeDir)) {
    throw new Error(
      `Subagent session '${child.id}' directory '${child.directory}' does not match its isolated worktree '${worktreeDir}'.`,
    )
  }
  if (!fsSync.existsSync(worktreeDir)) {
    throw new Error(
      `Subagent session '${child.id}' isolated worktree '${worktreeDir}' is no longer present on disk and cannot be resumed; spawn a new subagent instead.`,
    )
  }
  return worktreeDir
}

interface WorktreeStatusEntry {
  readonly path: string
  readonly untracked: boolean
  readonly digest: string
}

async function computeWorktreeFileDigest(absPath: string): Promise<string> {
  let stat: fsSync.Stats
  try {
    stat = await fs.lstat(absPath)
  } catch {
    return "<deleted>"
  }
  if (stat.isSymbolicLink()) {
    try {
      const target = await fs.readlink(absPath)
      return `symlink:${createHash("sha256").update(target).digest("hex")}`
    } catch {
      return "<deleted>"
    }
  }
  if (stat.isDirectory()) return "<dir>"
  if (!stat.isFile()) return "<special>"

  if (stat.size <= MAX_WORKTREE_STREAM_HASH_BYTES) {
    return new Promise<string>((resolve) => {
      const hash = createHash("sha256")
      const stream = fsSync.createReadStream(absPath, { highWaterMark: 64 * 1024 })
      stream.on("data", (chunk) => {
        hash.update(chunk)
      })
      stream.on("end", () => resolve(hash.digest("hex")))
      stream.on("error", () => resolve("<deleted>"))
    })
  }

  // Bound RAM and I/O for oversized build/media artifacts (>16 MiB) using a
  // deterministic head + tail sample combined with file size and mtime.
  let handle: fs.FileHandle | undefined
  try {
    handle = await fs.open(absPath, "r")
    const head = Buffer.allocUnsafe(WORKTREE_LARGE_FILE_SAMPLE_BYTES)
    const tail = Buffer.allocUnsafe(WORKTREE_LARGE_FILE_SAMPLE_BYTES)
    const headRead = await handle.read(head, 0, head.length, 0)
    const tailOffset = Math.max(0, stat.size - WORKTREE_LARGE_FILE_SAMPLE_BYTES)
    const tailRead = await handle.read(tail, 0, tail.length, tailOffset)
    const hash = createHash("sha256")
    hash.update(`large:${stat.size}:${Math.trunc(stat.mtimeMs)}:`)
    hash.update(head.subarray(0, headRead.bytesRead))
    hash.update(tail.subarray(0, tailRead.bytesRead))
    return `large:${stat.size}:${hash.digest("hex")}`
  } catch {
    return "<deleted>"
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

function isSharedDependencyRelPath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/")
  return SHARED_DEPENDENCY_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`))
}

async function copyWorkspaceEntry(src: string, dst: string): Promise<void> {
  let stat: fsSync.Stats
  try {
    stat = await fs.lstat(src)
  } catch {
    return
  }
  await fs.mkdir(path.dirname(dst), { recursive: true })
  if (stat.isSymbolicLink()) {
    const linkTarget = await fs.readlink(src)
    await fs.rm(dst, { force: true }).catch(() => undefined)
    await fs.symlink(linkTarget, dst).catch(() => undefined)
    return
  }
  if (stat.isFile()) {
    await fs.copyFile(src, dst)
  }
}

async function syncParentDirtyWorkspaceToWorktree(
  resolvedBase: string,
  worktreeDir: string,
  baseHead: string,
): Promise<void> {
  const excludeSpecs = SHARED_DEPENDENCY_DIRS.map((dir) => `:(exclude)${dir}`)
  const [trackedDiffRes, untrackedRes] = await Promise.all([
    hostGit(["diff", "--no-renames", "--name-status", "-z", baseHead, "--", ".", ...excludeSpecs], {
      cwd: resolvedBase,
      timeoutProfile: "default",
    }),
    hostGit(["ls-files", "--others", "--exclude-standard", "-z", "--", ".", ...excludeSpecs], {
      cwd: resolvedBase,
      timeoutProfile: "default",
    }),
  ])

  if (trackedDiffRes.exitCode === 0) {
    const tokens = trackedDiffRes.stdout.toString("utf8").split("\0")
    for (let idx = 0; idx + 1 < tokens.length; idx += 2) {
      const status = tokens[idx] ?? ""
      const relPath = tokens[idx + 1] ?? ""
      if (!status || !relPath || isSharedDependencyRelPath(relPath)) continue
      const dst = path.resolve(worktreeDir, relPath)
      if (!Filesystem.contains(worktreeDir, dst)) continue
      if (status.startsWith("D")) {
        await fs.rm(dst, { force: true }).catch(() => undefined)
      } else {
        await copyWorkspaceEntry(path.resolve(resolvedBase, relPath), dst)
      }
    }
  }

  if (untrackedRes.exitCode === 0) {
    const tokens = untrackedRes.stdout.toString("utf8").split("\0")
    for (const relPath of tokens) {
      if (!relPath || isSharedDependencyRelPath(relPath)) continue
      const dst = path.resolve(worktreeDir, relPath)
      if (!Filesystem.contains(worktreeDir, dst)) continue
      await copyWorkspaceEntry(path.resolve(resolvedBase, relPath), dst)
    }
  }
}

async function linkSharedDependencyDirs(resolvedBase: string, worktreeDir: string): Promise<void> {
  for (const depDir of SHARED_DEPENDENCY_DIRS) {
    const srcDep = path.join(resolvedBase, depDir)
    const dstDep = path.join(worktreeDir, depDir)
    if (fsSync.existsSync(dstDep)) continue
    const stat = await fs.lstat(srcDep).catch(() => undefined)
    if (!stat || (!stat.isDirectory() && !stat.isSymbolicLink())) continue
    const targetDir = stat.isSymbolicLink() ? await fs.realpath(srcDep).catch(() => srcDep) : srcDep
    await fs.symlink(targetDir, dstDep, process.platform === "win32" ? "junction" : "dir").catch(() => undefined)
  }
}

async function unlinkSharedDependencyDirs(worktreeDir: string): Promise<void> {
  if (!fsSync.existsSync(worktreeDir)) return
  for (const depDir of SHARED_DEPENDENCY_DIRS) {
    const dstDep = path.join(worktreeDir, depDir)
    const stat = await fs.lstat(dstDep).catch(() => undefined)
    if (!stat?.isSymbolicLink()) continue
    await fs.unlink(dstDep).catch(async () => {
      await fs.rmdir(dstDep).catch(() => undefined)
    })
  }
}

async function captureWorktreeStatusEntries(worktreeDir: string): Promise<Map<string, WorktreeStatusEntry>> {
  const excludeSpecs = SHARED_DEPENDENCY_DIRS.map((dir) => `:(exclude)${dir}`)
  const statusRes = await hostGit(
    ["status", "--porcelain", "-z", "-uall", "--no-renames", "--", ".", ...excludeSpecs],
    {
      cwd: worktreeDir,
      timeoutProfile: "fast",
    },
  )
  const parsed: Array<{ path: string; untracked: boolean; absPath: string }> = []
  const chunks = statusRes.stdout.toString("utf8").split("\0")
  for (const chunk of chunks) {
    if (chunk.length <= 3) continue
    const code = chunk.slice(0, 2)
    const relPath = chunk.slice(3)
    if (!relPath || isSharedDependencyRelPath(relPath)) continue
    parsed.push({
      path: relPath,
      untracked: code === "??",
      absPath: path.join(worktreeDir, relPath),
    })
  }

  const results = new Array<WorktreeStatusEntry>(parsed.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(WORKTREE_HASH_CONCURRENCY, parsed.length) }, async () => {
    while (true) {
      const idx = cursor
      cursor += 1
      if (idx >= parsed.length) return
      const item = parsed[idx]!
      const digest = await computeWorktreeFileDigest(item.absPath)
      results[idx] = {
        path: item.path,
        untracked: item.untracked,
        digest,
      }
    }
  })
  await Promise.all(workers)

  const entries = new Map<string, WorktreeStatusEntry>()
  for (const entry of results) {
    entries.set(entry.path, entry)
  }
  return entries
}

async function captureWorktreeDirtyFileDigests(worktreeDir: string): Promise<Record<string, string>> {
  const entries = await captureWorktreeStatusEntries(worktreeDir)
  const digests: Record<string, string> = {}
  for (const [relPath, entry] of entries) {
    digests[relPath] = entry.digest
  }
  return digests
}

export async function createSubagentWorktree(baseWorktree: string): Promise<{
  worktreeDir: string
  baseWorktree: string
  baseHead: string
  baselineDigests: Record<string, string>
  parentBaselineDigests: Record<string, string>
}> {
  const resolvedBase = Filesystem.resolve(baseWorktree)
  if (!Project.isGitRepo(resolvedBase)) {
    throw new Error("delegate_agent(isolation='worktree') requires a Git repository workspace.")
  }
  const headCheck = await hostGit(["rev-parse", "--verify", "HEAD"], {
    cwd: resolvedBase,
    timeoutProfile: "fast",
  })
  if (headCheck.exitCode !== 0) {
    throw new Error("delegate_agent(isolation='worktree') requires at least one Git commit (HEAD) in the repository.")
  }
  const baseHead = headCheck.text().trim()
  const tempRoot = await Global.createTemporaryDirectory("subagent-worktree-")
  const worktreeDir = Filesystem.resolve(path.join(tempRoot, "wt"))
  const added = await hostGit(["worktree", "add", "--detach", worktreeDir, baseHead], {
    cwd: resolvedBase,
    timeoutProfile: "default",
  })
  if (added.exitCode !== 0) {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
    const reason = added.stderr.toString("utf8").trim() || added.stdout.toString("utf8").trim() || "git worktree add failed"
    throw new Error(`Failed to create isolated subagent worktree: ${reason}`)
  }

  // Sync uncommitted tracked modifications/deletions and non-ignored untracked
  // files from the parent working tree, then link top-level `node_modules` /
  // `.venv` via directory junctions / symlinks so tests and typecheck work immediately.
  await syncParentDirtyWorkspaceToWorktree(resolvedBase, worktreeDir, baseHead)
  await linkSharedDependencyDirs(resolvedBase, worktreeDir)
  const parentBaselineDigests = await captureWorktreeDirtyFileDigests(worktreeDir)

  // Carry over untracked project-local `.opencorvus/opencorvus.jsonc` (or `.json`)
  // so the isolated worktree inherits project provider/model/LSP configuration,
  // then pre-boot `Instance` once to record the exact bootstrap metadata baseline
  // (e.g. `.gitignore` / `.gitattributes` ensured by `ensureGitProjectMetadata`)
  // so unmodified runtime bootstrap files are excluded from `changed_files`.
  for (const cfgRel of [".opencorvus/opencorvus.jsonc", ".opencorvus/opencorvus.json"]) {
    const srcCfg = path.join(resolvedBase, cfgRel)
    const dstCfg = path.join(worktreeDir, cfgRel)
    if (fsSync.existsSync(srcCfg) && !fsSync.existsSync(dstCfg)) {
      await fs.mkdir(path.dirname(dstCfg), { recursive: true })
      await fs.copyFile(srcCfg, dstCfg)
    }
  }

  const baselineDigests = await Instance.provide({
    directory: worktreeDir,
    init: InstanceBootstrap,
    fn: async () => await captureWorktreeDirtyFileDigests(worktreeDir),
  })

  ensureWorktreeDeletionCleanupListener()
  return { worktreeDir, baseWorktree: resolvedBase, baseHead, baselineDigests, parentBaselineDigests }
}

export async function removeSubagentWorktree(baseWorktree: string, worktreeDir: string): Promise<void> {
  if (fsSync.existsSync(worktreeDir)) {
    await Instance.provide({
      directory: worktreeDir,
      fn: () => Instance.dispose(),
    }).catch(() => undefined)
    await unlinkSharedDependencyDirs(worktreeDir)
  }
  let gitRemoveError: string | undefined
  if (fsSync.existsSync(baseWorktree)) {
    const removed = await hostGit(["worktree", "remove", "--force", worktreeDir], {
      cwd: baseWorktree,
      timeoutProfile: "default",
    }).catch((error) => {
      gitRemoveError = error instanceof Error ? error.message : String(error)
      return undefined
    })
    if (removed && removed.exitCode !== 0) {
      gitRemoveError = removed.stderr.toString("utf8").trim() || removed.stdout.toString("utf8").trim() || undefined
    }
    await hostGit(["worktree", "prune"], {
      cwd: baseWorktree,
      timeoutProfile: "fast",
    }).catch(() => undefined)
  }
  const parentTempRoot = path.dirname(worktreeDir)
  let fsRemoveError: unknown
  try {
    await fs.rm(parentTempRoot, { recursive: true, force: true })
  } catch (error) {
    fsRemoveError = error
  }
  if (fsSync.existsSync(worktreeDir)) {
    const detail = [
      gitRemoveError,
      fsRemoveError instanceof Error ? fsRemoveError.message : fsRemoveError ? String(fsRemoveError) : undefined,
    ]
      .filter(Boolean)
      .join("; ")
    throw new Error(
      `Failed to remove subagent worktree '${worktreeDir}'${detail ? `: ${detail}` : " (directory still present on disk)"}`,
    )
  }
}

async function readUntrackedFilePreviews(
  worktreeDir: string,
  untrackedFiles: readonly string[],
  maxTotalChars = MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS,
): Promise<string> {
  const blocks: string[] = []
  let accumulatedChars = 0
  for (let i = 0; i < untrackedFiles.length; i += 1) {
    const relPath = untrackedFiles[i]!
    if (accumulatedChars >= maxTotalChars) {
      blocks.push(`...[omitted ${untrackedFiles.length - i} remaining untracked file previews]`)
      break
    }
    const absPath = path.join(worktreeDir, relPath)
    let handle: fs.FileHandle | undefined
    try {
      handle = await fs.open(absPath, "r")
      const stat = await handle.stat()
      if (!stat.isFile()) {
        const block = `--- /dev/null\n+++ b/${relPath}\n[non-regular untracked entry]`
        blocks.push(block)
        accumulatedChars += block.length + 2
        continue
      }
      const readLen = Math.min(stat.size, MAX_UNTRACKED_PREVIEW_READ_BYTES)
      const buf = Buffer.allocUnsafe(readLen)
      const { bytesRead } = readLen > 0 ? await handle.read(buf, 0, readLen, 0) : { bytesRead: 0 }
      const sample = buf.subarray(0, bytesRead)
      if (sample.includes(0)) {
        const block = `--- /dev/null\n+++ b/${relPath}\n[binary untracked file: ${stat.size} bytes]`
        blocks.push(block)
        accumulatedChars += block.length + 2
        continue
      }
      const text = decodeUtf8Prefix(sample, sample.byteLength)
      const truncatedByBytes = stat.size > bytesRead
      const clipped =
        text.length > MAX_UNTRACKED_FILE_PREVIEW_CHARS
          ? `${text.slice(0, MAX_UNTRACKED_FILE_PREVIEW_CHARS)}\n...[untracked file truncated at ${MAX_UNTRACKED_FILE_PREVIEW_CHARS} chars]`
          : truncatedByBytes
            ? `${text}\n...[untracked file truncated at ${MAX_UNTRACKED_PREVIEW_READ_BYTES} bytes of ${stat.size}]`
            : text
      const prefixed = clipped
        .split(/\r?\n/)
        .map((line) => `+${line}`)
        .join("\n")
      const block = `--- /dev/null\n+++ b/${relPath}\n${prefixed}`
      blocks.push(block)
      accumulatedChars += block.length + 2
    } catch {
      const block = `--- /dev/null\n+++ b/${relPath}\n[unreadable untracked file]`
      blocks.push(block)
      accumulatedChars += block.length + 2
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }
  return blocks.join("\n\n")
}

/**
 * Pure non-destructive inspection of a worktree-isolated subagent's repository
 * state, covering committed changes on detached HEAD / created branches,
 * staged & unstaged tracked changes, and untracked files relative to the
 * recorded `baseHead` and `worktreeBaselineDigests`.
 */
export async function inspectSubagentWorktree(
  delegation: SessionLocalDelegationMetadata,
): Promise<SubagentWorktreeSummary | undefined> {
  if (delegation.worktreeIsolation !== true) return undefined
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory : ""
  const baseWorktree =
    typeof delegation.baseWorktree === "string" ? delegation.baseWorktree : Filesystem.resolve(Instance.worktree)
  const baseHead = typeof delegation.baseHead === "string" && delegation.baseHead.trim() ? delegation.baseHead.trim() : null
  if (!worktreeDir) return undefined

  if (delegation.worktreeState === "discarded" || (delegation.worktreeState === "applied" && !fsSync.existsSync(worktreeDir))) {
    const terminalState = delegation.worktreeState === "applied" ? "applied" : "discarded"
    return SubagentWorktreeSummarySchema.parse({
      isolation: "worktree",
      state: terminalState,
      cleaned_up: true,
      worktree_path: null,
      base_worktree: baseWorktree,
      base_head: baseHead,
      head: null,
      branch: null,
      commits: [],
      changed_files: [],
      untracked_files: [],
      has_changes: false,
      diff_preview: "",
    })
  }

  if (!fsSync.existsSync(worktreeDir)) {
    return SubagentWorktreeSummarySchema.parse({
      isolation: "worktree",
      state: "missing",
      cleaned_up: true,
      worktree_path: null,
      base_worktree: baseWorktree,
      base_head: baseHead,
      head: null,
      branch: null,
      commits: [],
      changed_files: [],
      untracked_files: [],
      has_changes: false,
      diff_preview: "",
    })
  }

  const [headRes, branchRes, statusEntries] = await Promise.all([
    hostGit(["rev-parse", "--verify", "HEAD"], { cwd: worktreeDir, timeoutProfile: "fast" }),
    hostGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: worktreeDir, timeoutProfile: "fast" }),
    captureWorktreeStatusEntries(worktreeDir),
  ])
  const currentHead = headRes.exitCode === 0 ? headRes.text().trim() || null : null
  const branchRaw = branchRes.exitCode === 0 ? branchRes.text().trim() : ""
  const branch = branchRaw && branchRaw !== "HEAD" ? branchRaw : null

  const commits: SubagentWorktreeCommit[] = []
  const committedFiles = new Set<string>()
  const baseHeadUnknown = baseHead === null
  if (baseHead && currentHead && baseHead !== currentHead) {
    const [revListRes, committedNamesRes] = await Promise.all([
      hostGit(["rev-list", "--reverse", "--format=%H\t%s", `${baseHead}..HEAD`], {
        cwd: worktreeDir,
        timeoutProfile: "fast",
      }),
      hostGit(["diff", "--name-only", `${baseHead}..HEAD`], {
        cwd: worktreeDir,
        timeoutProfile: "fast",
      }),
    ])
    if (revListRes.exitCode === 0) {
      for (const line of revListRes.text().split(/\r?\n/)) {
        if (!line || line.startsWith("commit ")) continue
        const tab = line.indexOf("\t")
        if (tab <= 0) continue
        commits.push({ sha: line.slice(0, tab), subject: line.slice(tab + 1) })
      }
    }
    if (committedNamesRes.exitCode === 0) {
      for (const line of committedNamesRes.text().split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) committedFiles.add(trimmed)
      }
    }
  }

  const baselineDigests =
    delegation.worktreeBaselineDigests &&
    typeof delegation.worktreeBaselineDigests === "object" &&
    !Array.isArray(delegation.worktreeBaselineDigests)
      ? (delegation.worktreeBaselineDigests as Record<string, string>)
      : {}
  const dirtyChangedFiles = new Set<string>()
  const untrackedFiles: string[] = []
  const allStatusPaths = new Set([...statusEntries.keys(), ...Object.keys(baselineDigests)])
  for (const relPath of allStatusPaths) {
    const current = statusEntries.get(relPath)
    if (current) {
      if (current.digest !== baselineDigests[relPath]) {
        dirtyChangedFiles.add(relPath)
        if (current.untracked) {
          untrackedFiles.push(relPath)
        }
      }
      continue
    }
    // `relPath` was dirty at spawn (`baselineDigests`) and is now clean in `git status`:
    // check whether the working-tree bytes actually changed from spawn (e.g. reverted to HEAD)
    // vs merely having the unchanged inherited dirty bytes swept into a subagent commit.
    const actualDigest = await computeWorktreeFileDigest(path.join(worktreeDir, relPath))
    if (actualDigest !== baselineDigests[relPath]) {
      dirtyChangedFiles.add(relPath)
    }
  }
  untrackedFiles.sort()

  const netCommittedFiles = new Set<string>()
  for (const relPath of committedFiles) {
    if (Object.prototype.hasOwnProperty.call(baselineDigests, relPath)) {
      const actualDigest = statusEntries.get(relPath)?.digest ?? (await computeWorktreeFileDigest(path.join(worktreeDir, relPath)))
      if (actualDigest !== baselineDigests[relPath]) {
        netCommittedFiles.add(relPath)
      }
    } else {
      netCommittedFiles.add(relPath)
    }
  }

  const untrackedSet = new Set(untrackedFiles)
  const changedFiles = [...new Set([...netCommittedFiles, ...dirtyChangedFiles])].sort()
  const trackedChangedFiles = changedFiles.filter((file) => !untrackedSet.has(file))

  const [trackedDiff, untrackedDiff] = await Promise.all([
    trackedChangedFiles.length > 0
      ? hostGit(["diff", baseHead ?? "HEAD", "--", ...trackedChangedFiles], {
          cwd: worktreeDir,
          timeoutProfile: "default",
        }).then((res) => res.text().trim())
      : Promise.resolve(""),
    untrackedFiles.length > 0 ? readUntrackedFilePreviews(worktreeDir, untrackedFiles) : Promise.resolve(""),
  ])
  const diffChunks = [trackedDiff, untrackedDiff].filter(Boolean)
  const rawDiff = diffChunks.join("\n\n").trim()
  const boundedWindow =
    rawDiff.length > MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS
      ? rawDiff.slice(0, MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS)
      : rawDiff
  const redactedDiff = redactInlinePayloads(boundedWindow)
  const diffPreview =
    redactedDiff.length > MAX_WORKTREE_DIFF_PREVIEW_CHARS || rawDiff.length > MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS
      ? `${redactedDiff.slice(0, MAX_WORKTREE_DIFF_PREVIEW_CHARS)}\n...[diff preview truncated at ${MAX_WORKTREE_DIFF_PREVIEW_CHARS} chars]`
      : redactedDiff

  const hasChanges =
    commits.length > 0 ||
    changedFiles.length > 0 ||
    (baseHead !== null && currentHead !== null && currentHead !== baseHead) ||
    baseHeadUnknown

  return SubagentWorktreeSummarySchema.parse({
    isolation: "worktree",
    state: "active",
    cleaned_up: false,
    worktree_path: worktreeDir,
    base_worktree: baseWorktree,
    base_head: baseHead,
    head: currentHead,
    branch,
    commits,
    changed_files: changedFiles,
    untracked_files: untrackedFiles,
    has_changes: hasChanges,
    diff_preview: diffPreview,
    ...(baseHeadUnknown ? { base_head_unknown: true } : {}),
  })
}

/**
 * Stops a running subagent while preserving its isolated worktree and all
 * uncommitted/committed artifacts. When the child had already settled before
 * cancellation, reports `cancelled: false, already_settled: true` truthfully.
 */
export async function cancelManagedSubagent(input: {
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
}): Promise<SubagentCancelReceipt> {
  const { delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const before = SubagentRuntime.getManagedRun(input.parentSessionID, input.sessionID)
  const wasRunning = before?.status === "running"
  const snapshot = await SubagentRuntime.cancelManagedRun({
    parentSessionID: input.parentSessionID,
    sessionID: input.sessionID,
    reason: input.reason,
  })
  const worktree = await inspectSubagentWorktree(delegation)
  return {
    kind: "cancelled",
    session_id: snapshot.sessionID,
    status: snapshot.status,
    cancelled: wasRunning,
    already_settled: !wasRunning,
    snapshot,
    ...(worktree ? { worktree } : {}),
  }
}

/**
 * Explicitly abandons a child subagent's isolated worktree and reclaims its
 * environment. Stops the child first if still running, records a factual
 * receipt of discarded commits/files, removes the worktree, and persists
 * `worktreeState: "discarded"` on the child Session so subsequent `resume`
 * fails closed.
 */
export async function discardManagedSubagent(input: {
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
}): Promise<SubagentDiscardReceipt> {
  const { child, delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const snapshot = await SubagentRuntime.cancelManagedRun({
    parentSessionID: input.parentSessionID,
    sessionID: input.sessionID,
    reason: input.reason ?? `Discarded by parent session ${input.parentSessionID}`,
  })
  if (delegation.worktreeIsolation !== true) {
    return {
      kind: "discarded",
      session_id: snapshot.sessionID,
      status: snapshot.status,
      had_worktree: false,
      worktree_cleaned_up: false,
      worktree_path: null,
      discarded_commits: [],
      discarded_files: [],
      snapshot,
    }
  }
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory : ""
  const baseWorktree =
    typeof delegation.baseWorktree === "string" ? delegation.baseWorktree : Filesystem.resolve(Instance.worktree)
  const preDiscard = await inspectSubagentWorktree(delegation)
  if (worktreeDir && fsSync.existsSync(worktreeDir)) {
    await removeSubagentWorktree(baseWorktree, worktreeDir)
  }
  await Session.mergeMetadata({
    sessionID: child.id,
    patch: {
      delegation: {
        ...delegation,
        worktreeState: "discarded" satisfies SubagentWorktreeState,
        discardedAt: Date.now(),
      },
    },
  })
  return {
    kind: "discarded",
    session_id: snapshot.sessionID,
    status: snapshot.status,
    had_worktree: true,
    worktree_cleaned_up: true,
    worktree_path: preDiscard?.worktree_path ?? (worktreeDir || null),
    discarded_commits: preDiscard?.commits ?? [],
    discarded_files: preDiscard?.changed_files ?? [],
    snapshot,
  }
}

/**
 * Atomically merges a settled worktree-isolated subagent's net file additions,
 * modifications, and deletions back into the parent workspace (`baseWorktree`).
 * Pre-verifies that the parent workspace has zero conflicting concurrent edits
 * since spawn before writing any bytes, records `FileTime` and `FileCheckpoints`
 * on the parent session, and cleans up the temporary worktree by default.
 */
export async function applyManagedSubagent(input: {
  readonly parentSessionID: string
  readonly sessionID: string
  readonly messageID?: string
  readonly cleanup?: boolean
  readonly sandboxPolicy?: z.input<typeof Sandbox.SandboxPolicySchema>
}): Promise<SubagentApplyReceipt> {
  const { child, delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const activeRun = SubagentRuntime.getManagedRun(input.parentSessionID, input.sessionID)
  if (activeRun?.status === "running") {
    throw new Error(
      `Subagent session '${input.sessionID}' is still running; call delegate_agent with action='wait' or action='cancel' before applying its worktree.`,
    )
  }
  if (delegation.worktreeIsolation !== true) {
    throw new Error(
      `Subagent session '${input.sessionID}' was not spawned with isolation='worktree'; shared-workspace edits are already in place.`,
    )
  }
  if (delegation.worktreeState === "discarded") {
    throw new Error(`Subagent session '${input.sessionID}' worktree was discarded and cannot be applied.`)
  }
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory.trim() : ""
  const baseWorktree =
    typeof delegation.baseWorktree === "string" && delegation.baseWorktree.trim()
      ? Filesystem.resolve(delegation.baseWorktree)
      : Filesystem.resolve(Instance.worktree)
  const baseHead =
    typeof delegation.baseHead === "string" && delegation.baseHead.trim() ? delegation.baseHead.trim() : null
  if (!worktreeDir || !fsSync.existsSync(worktreeDir)) {
    throw new Error(
      delegation.worktreeState === "applied"
        ? `Subagent session '${input.sessionID}' worktree was already applied and cleaned up.`
        : `Subagent session '${input.sessionID}' isolated worktree is missing on disk.`,
    )
  }
  if (!baseHead) {
    throw new Error(`Subagent session '${input.sessionID}' worktree is missing baseHead metadata and cannot be safely applied.`)
  }

  const baselineDigests =
    delegation.worktreeBaselineDigests &&
    typeof delegation.worktreeBaselineDigests === "object" &&
    !Array.isArray(delegation.worktreeBaselineDigests)
      ? (delegation.worktreeBaselineDigests as Record<string, string>)
      : {}
  const parentBaselineDigests =
    delegation.worktreeParentBaselineDigests &&
    typeof delegation.worktreeParentBaselineDigests === "object" &&
    !Array.isArray(delegation.worktreeParentBaselineDigests)
      ? (delegation.worktreeParentBaselineDigests as Record<string, string>)
      : baselineDigests

  const excludeSpecs = SHARED_DEPENDENCY_DIRS.map((dir) => `:(exclude)${dir}`)
  const [wtDiffRes, statusEntries] = await Promise.all([
    hostGit(["diff", "--no-renames", "--name-only", "-z", baseHead, "--", ".", ...excludeSpecs], {
      cwd: worktreeDir,
      timeoutProfile: "default",
    }),
    captureWorktreeStatusEntries(worktreeDir),
  ])
  const worktreeDiffFromBaseHead = new Set<string>()
  if (wtDiffRes.exitCode === 0) {
    for (const token of wtDiffRes.stdout.toString("utf8").split("\0")) {
      if (token && !isSharedDependencyRelPath(token)) worktreeDiffFromBaseHead.add(token)
    }
  }
  for (const [relPath, entry] of statusEntries) {
    if (entry.untracked && !isSharedDependencyRelPath(relPath)) {
      worktreeDiffFromBaseHead.add(relPath)
    }
  }

  const candidatePaths = [...new Set([...worktreeDiffFromBaseHead, ...Object.keys(baselineDigests)])].sort()
  interface PendingApplyOp {
    readonly relPath: string
    readonly action: "write" | "delete"
    readonly sourceAbs: string
    readonly targetAbs: string
    readonly worktreeDigest: string
  }
  const ops: PendingApplyOp[] = []

  for (const relPath of candidatePaths) {
    if (!relPath || isSharedDependencyRelPath(relPath)) continue
    const hasBaseline = Object.prototype.hasOwnProperty.call(baselineDigests, relPath)
    const sourceAbs = path.resolve(worktreeDir, relPath)
    const targetAbs = path.resolve(baseWorktree, relPath)
    if (
      !Filesystem.contains(worktreeDir, sourceAbs) ||
      !Filesystem.contains(baseWorktree, targetAbs) ||
      Filesystem.normalizeForCompare(targetAbs) === Filesystem.normalizeForCompare(baseWorktree)
    ) {
      throw new Error(`Refusing to apply path '${relPath}' escaping parent workspace '${baseWorktree}'.`)
    }
    let worktreeDigest: string
    if (hasBaseline) {
      worktreeDigest = statusEntries.get(relPath)?.digest ?? (await computeWorktreeFileDigest(sourceAbs))
      if (worktreeDigest === baselineDigests[relPath]) continue
    } else {
      if (!worktreeDiffFromBaseHead.has(relPath)) continue
      worktreeDigest = statusEntries.get(relPath)?.digest ?? (await computeWorktreeFileDigest(sourceAbs))
    }
    if (input.sandboxPolicy) {
      Sandbox.assertFileWriteAllowed(input.sandboxPolicy, targetAbs)
    }
    ops.push({
      relPath,
      action: worktreeDigest === "<deleted>" ? "delete" : "write",
      sourceAbs,
      targetAbs,
      worktreeDigest,
    })
  }

  const settledStatus: ManagedSubagentRunSnapshot["status"] = activeRun?.status ?? "completed"
  if (ops.length === 0) {
    const shouldCleanup = input.cleanup !== false
    if (shouldCleanup) {
      await removeSubagentWorktree(baseWorktree, worktreeDir)
      await Session.mergeMetadata({
        sessionID: child.id,
        patch: {
          delegation: {
            ...delegation,
            worktreeState: "applied" satisfies SubagentWorktreeState,
            appliedAt: Date.now(),
          },
        },
      })
    }
    return {
      kind: "applied",
      applied: true,
      session_id: child.id,
      status: settledStatus,
      applied_files: [],
      deleted_files: [],
      conflicts: [],
      worktree_cleaned_up: shouldCleanup,
      worktree_path: shouldCleanup ? null : worktreeDir,
    }
  }

  const changedRelPaths = ops.map((op) => op.relPath)
  const [parentTrackedDiffRes, parentUntrackedRes] = await Promise.all([
    hostGit(["diff", "--no-renames", "--name-only", "-z", baseHead, "--", ...changedRelPaths], {
      cwd: baseWorktree,
      timeoutProfile: "default",
    }),
    hostGit(["ls-files", "--others", "-z", "--", ...changedRelPaths], {
      cwd: baseWorktree,
      timeoutProfile: "fast",
    }),
  ])
  const parentChangedFromBaseHead = new Set<string>()
  if (parentTrackedDiffRes.exitCode === 0) {
    for (const token of parentTrackedDiffRes.stdout.toString("utf8").split("\0")) {
      if (token) parentChangedFromBaseHead.add(token)
    }
  }
  if (parentUntrackedRes.exitCode === 0) {
    for (const token of parentUntrackedRes.stdout.toString("utf8").split("\0")) {
      if (token) parentChangedFromBaseHead.add(token)
    }
  }

  let checkpointWarning: string | undefined
  const appliedFiles: string[] = []
  const deletedFiles: string[] = []
  const conflicts = await FileTime.withLocks(
    ops.map((op) => op.targetAbs),
    async () => {
      const detectedConflicts: SubagentApplyConflict[] = []
      for (const op of ops) {
        const parentCurrentDigest = await computeWorktreeFileDigest(op.targetAbs)
        if (parentCurrentDigest === op.worktreeDigest) continue
        if (Object.prototype.hasOwnProperty.call(parentBaselineDigests, op.relPath)) {
          const expectedParentDigest = parentBaselineDigests[op.relPath]!
          if (parentCurrentDigest !== expectedParentDigest) {
            detectedConflicts.push({
              path: op.relPath,
              reason:
                parentCurrentDigest === "<deleted>"
                  ? "File was concurrently deleted in parent workspace after subagent spawn"
                  : "File was concurrently modified in parent workspace after subagent spawn",
            })
          }
        } else if (parentChangedFromBaseHead.has(op.relPath)) {
          detectedConflicts.push({
            path: op.relPath,
            reason:
              parentCurrentDigest === "<deleted>"
                ? "File was concurrently deleted in parent workspace after subagent spawn"
                : "File was concurrently created or modified in parent workspace after subagent spawn",
          })
        }
      }
      if (detectedConflicts.length > 0) {
        return detectedConflicts
      }

      const checkpointFiles: FileCheckpointChange[] = []

      for (const op of ops) {
        const beforeStat = await fs.lstat(op.targetAbs).catch(() => undefined)
        const existedBefore = Boolean(beforeStat)
        const beforeBytes =
          beforeStat?.isFile() && beforeStat.size <= FileCheckpoints.MAX_SINGLE_FILE_BYTES
            ? await fs.readFile(op.targetAbs).catch(() => undefined)
            : undefined

        if (op.action === "delete") {
          await fs.rm(op.targetAbs, { force: true })
          FileTime.forget(input.parentSessionID, op.targetAbs)
          deletedFiles.push(op.relPath)
          checkpointFiles.push({
            filePath: op.targetAbs,
            existedBefore,
            ...(beforeBytes ? { beforeBytes } : {}),
          })
        } else {
          const srcStat = await fs.lstat(op.sourceAbs)
          await fs.mkdir(path.dirname(op.targetAbs), { recursive: true })
          if (srcStat.isSymbolicLink()) {
            const linkTarget = await fs.readlink(op.sourceAbs)
            await fs.rm(op.targetAbs, { force: true }).catch(() => undefined)
            await fs.symlink(linkTarget, op.targetAbs)
            FileTime.forget(input.parentSessionID, op.targetAbs)
            appliedFiles.push(op.relPath)
          } else {
            const afterBytes = await fs.readFile(op.sourceAbs)
            await fs.writeFile(op.targetAbs, afterBytes)
            FileTime.read(input.parentSessionID, op.targetAbs, afterBytes, input.messageID)
            appliedFiles.push(op.relPath)
            if (afterBytes.byteLength <= FileCheckpoints.MAX_SINGLE_FILE_BYTES) {
              checkpointFiles.push({ filePath: op.targetAbs, existedBefore, beforeBytes, afterBytes })
            }
          }
        }
      }

      if (input.messageID) {
        checkpointWarning = await FileCheckpoints.recordCommitted({
          sessionID: input.parentSessionID,
          messageID: input.messageID,
          tool: "delegate_agent",
          files: checkpointFiles,
        }, appliedFiles.length + deletedFiles.length)
      }
      return []
    },
  )

  if (conflicts.length > 0) {
    return {
      kind: "apply_conflict",
      applied: false,
      session_id: child.id,
      status: settledStatus,
      applied_files: [],
      deleted_files: [],
      conflicts,
      worktree_cleaned_up: false,
      worktree_path: worktreeDir,
    }
  }

  const shouldCleanup = input.cleanup !== false
  if (shouldCleanup) {
    await removeSubagentWorktree(baseWorktree, worktreeDir)
    await Session.mergeMetadata({
      sessionID: child.id,
      patch: {
        delegation: {
          ...delegation,
          worktreeState: "applied" satisfies SubagentWorktreeState,
          appliedAt: Date.now(),
        },
      },
    })
  } else {
    const refreshedDigests = await captureWorktreeDirtyFileDigests(worktreeDir)
    await Session.mergeMetadata({
      sessionID: child.id,
      patch: {
        delegation: {
          ...delegation,
          worktreeBaselineDigests: refreshedDigests,
          worktreeParentBaselineDigests: refreshedDigests,
        },
      },
    })
  }

  return {
    kind: "applied",
    applied: true,
    session_id: child.id,
    status: settledStatus,
    ...(checkpointWarning && { checkpoint_warning: checkpointWarning }),
    applied_files: appliedFiles,
    deleted_files: deletedFiles,
    conflicts: [],
    worktree_cleaned_up: shouldCleanup,
    worktree_path: shouldCleanup ? null : worktreeDir,
  }
}

function activeWorktreeTargetForDeletion(session: Session.Info): { baseWorktree: string; worktreeDir: string } | undefined {
  const delegation = readSessionDelegationMetadata(session)
  if (delegation.worktreeIsolation !== true) return undefined
  if (delegation.worktreeState === "discarded") return undefined
  const worktreeDir = typeof delegation.worktreeDirectory === "string" ? delegation.worktreeDirectory : ""
  const baseWorktree = typeof delegation.baseWorktree === "string" ? delegation.baseWorktree : ""
  if (!worktreeDir || !fsSync.existsSync(worktreeDir)) return undefined
  return { baseWorktree, worktreeDir }
}

/**
 * Best-effort cleanup of an owned worktree when its child or parent Session is
 * explicitly deleted (never invoked on ordinary completion or cancellation).
 */
export async function cleanupDeletedSessionWorktree(session: Session.Info): Promise<void> {
  const target = activeWorktreeTargetForDeletion(session)
  if (!target) return
  await removeSubagentWorktree(target.baseWorktree, target.worktreeDir).catch(() => undefined)
}

const worktreeDeletionCleanupState = createInstanceState(
  () => {
    const pendingCleanups = new Set<Promise<void>>()
    const unsubscribe = Bus.subscribe(Session.Event.Deleted, (evt) => {
      const deleted = evt.properties.info
      if (!activeWorktreeTargetForDeletion(deleted)) return
      let reservation: ReturnType<typeof RuntimeExecutionSettlement.reserve> | undefined
      try {
        reservation = RuntimeExecutionSettlement.reserve(
          "detached_dispatch_pipeline",
          `subagent-worktree-cleanup:${deleted.id}`,
        )
      } catch (error) {
        if (error instanceof RuntimeExecutionAdmissionClosedError) {
          log.warn("skipping detached subagent worktree cleanup after runtime admission closed", {
            sessionID: deleted.id,
          })
          return
        }
        throw error
      }
      const cleanupPromise = cleanupDeletedSessionWorktree(deleted).finally(() => {
        pendingCleanups.delete(cleanupPromise)
      })
      pendingCleanups.add(cleanupPromise)
      reservation.settleWith(cleanupPromise)
    })
    return { unsubscribe, pendingCleanups }
  },
  async (state) => {
    state.unsubscribe()
    if (state.pendingCleanups.size > 0) {
      await Promise.allSettled([...state.pendingCleanups])
    }
  },
  "session-subagent-worktree-cleanup",
)

export function ensureWorktreeDeletionCleanupListener(): void {
  try {
    worktreeDeletionCleanupState()
  } catch {
    // Ignore when invoked outside an active Project Instance context.
  }
}
