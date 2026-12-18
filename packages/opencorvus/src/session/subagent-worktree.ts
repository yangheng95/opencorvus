import { createHash } from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Bus } from "@/bus"
import { FileTime } from "@/file/time"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { Project } from "@/project/project"
import { RuntimeExecutionAdmissionClosedError, RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { SubagentRuntime, type ManagedSubagentRunSnapshot } from "@/runtime/subagent-runtime"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { FileCheckpoints, type FileCheckpointChange } from "@/snapshot/checkpoint"
import { existingRewindDirectory } from "@/snapshot/rewind-target"
import { Database, NotFoundError, and, eq, inArray, sql } from "@/storage/db"
import type { Tool } from "@/tool/tool"
import { Filesystem } from "@/util/filesystem"
import { gitPathBatches, hostGit } from "@/util/git"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Log } from "@/util/log"
import { joinAll, mapBounded } from "@/util/queue"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import { decodeUtf8Prefix, sliceUtf16 } from "@/util/utf8"

const log = Log.create({ service: "session.subagent-worktree" })

const MAX_WORKTREE_DIFF_PREVIEW_CHARS = 16_000
const MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS = MAX_WORKTREE_DIFF_PREVIEW_CHARS * 8
const MAX_UNTRACKED_FILE_PREVIEW_CHARS = 2_000
const MAX_UNTRACKED_PREVIEW_READ_BYTES = 8 * 1024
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

export function readSessionDelegationMetadata(session: Pick<Session.Info, "metadata">): SessionLocalDelegationMetadata {
  const rawDelegation =
    session.metadata && typeof session.metadata === "object" && "delegation" in session.metadata
      ? (session.metadata as { delegation?: unknown }).delegation
      : undefined
  return rawDelegation && typeof rawDelegation === "object" ? (rawDelegation as SessionLocalDelegationMetadata) : {}
}

function assertChildOwner(parentSessionID: string, child: { id: string; parentID?: string | null }) {
  if (child.parentID !== parentSessionID) {
    throw new Error(
      `delegate_agent cannot access session '${child.id}' because it is not owned by current session '${parentSessionID}'`,
    )
  }
}

export async function assertOwnedChildSession(parentSessionID: string, childSessionID: string) {
  const child = await Session.get(childSessionID)
  assertChildOwner(parentSessionID, child)
  return { child, delegation: readSessionDelegationMetadata(child) }
}

const childSessionIDs = Identifier.schema("session").array()

/** Check the whole wait batch before claiming any wake, in caller order. */
export function readOwnedWaitTargets(parentSessionID: string, sessionIDs: readonly string[], stage: "validate" | "collect") {
  const ids = childSessionIDs.parse(sessionIDs)
  const rows = Database.use(db => db.select({
    id: SessionTable.id, parentID: SessionTable.parent_id,
    isolated: sql`json_type(${SessionTable.metadata}, '$.delegation.worktreeIsolation') IS 'true'`.mapWith(Boolean),
    metadata: stage === "collect" ? SessionTable.metadata : sql<null>`null`,
  }).from(SessionTable).where(and(
    inArray(SessionTable.id, ids),
    // Prefer the exact keys over scanning every session in the project.
    sql`likely(${eq(SessionTable.project_id, Instance.project.id)})`,
    sessionNotDeletedSql(SessionTable.id),
  )).all())
  const byID = new Map(rows.map(row => [row.id, row]))
  for (const id of ids) {
    const child = byID.get(id)
    if (!child) throw new NotFoundError({ message: `Session not found: ${id}` })
    assertChildOwner(parentSessionID, child)
  }
  return byID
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
  const stat = await fs.lstat(absPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error
  })
  if (!stat) return "<deleted>"
  if (stat.isSymbolicLink()) {
    const target = await fs.readlink(absPath)
    return `symlink:${createHash("sha256").update(target).digest("hex")}`
  }
  if (stat.isDirectory()) return "<dir>"
  if (!stat.isFile()) return "<special>"

  const hash = createHash("sha256")
  for await (const chunk of fsSync.createReadStream(absPath)) hash.update(chunk)
  return hash.digest("hex")
}

function isSharedDependencyRelPath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/")
  return SHARED_DEPENDENCY_DIRS.some((dir) => normalized === dir || normalized.startsWith(`${dir}/`))
}

async function syncParentDirtyWorkspaceToWorktree(resolvedBase: string, worktreeDir: string, baseHead: string) {
  const inherited = await worktreePaths(resolvedBase, baseHead)
  // Git can report the new file before the old leaves below that path.
  const copies = new Map<string, { src: string; dst: string }>()
  for (const file of inherited.paths) {
    if (isSharedDependencyRelPath(file)) continue
    const src = path.resolve(resolvedBase, file)
    const dst = path.resolve(worktreeDir, file)
    if (!Filesystem.contains(resolvedBase, src) || !Filesystem.contains(worktreeDir, dst)) {
      throw new Error(`Invalid worktree path: ${file}`)
    }
    if (inherited.deleted.has(file)) await fs.rm(dst, { force: true })
    else copies.set(file, { src, dst })
  }

  // Remove only empty checkout directories between deleted leaves and
  // their replacements. An extra file from a checkout hook must survive.
  const obsolete = new Set<string>()
  for (const file of inherited.deleted) {
    const parents: string[] = []
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) {
      parents.push(dir)
      if (!copies.has(dir) && !obsolete.has(dir)) continue
      for (const parent of parents) obsolete.add(parent)
      break
    }
  }
  for (const dir of [...obsolete].sort().reverse()) await fs.rmdir(path.join(worktreeDir, dir))

  for (const [file, { src, dst }] of copies) {
    const stat = await fs.lstat(src)
    // A submodule or nested repository is a directory entry, not an ordinary file.
    if (stat.isDirectory()) {
      inherited.paths.delete(file)
      continue
    }
    await fs.mkdir(path.dirname(dst), { recursive: true })
    // Replace the checkout entry itself, even when Git checked out a link.
    await fs.rm(dst, { force: true })
    if (stat.isSymbolicLink()) await fs.symlink(await fs.readlink(src), dst)
    else if (stat.isFile()) await fs.copyFile(src, dst)
    else throw new Error(`Unsupported parent workspace entry: ${file}`)
  }
  // A checkout hook can create child-only files before this copy even starts.
  return worktreeVersions(await scanWorktreeFiles(worktreeDir, inherited, {}))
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

function worktreeBaseline(delegation: SessionLocalDelegationMetadata): Record<string, string> {
  const value = delegation.worktreeBaselineDigests
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string> : {}
}

function parentBaseline(delegation: SessionLocalDelegationMetadata): Record<string, string> {
  const value = delegation.worktreeParentBaselineDigests
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string> : worktreeBaseline(delegation)
}

// File operations can outlive the delegation snapshot, including a change to read-only.
function updateWorktree(sessionID: string, update: (current: SessionLocalDelegationMetadata) => SessionLocalDelegationMetadata) {
  Database.immediateTransaction(db => Session.mergeMetadataInTransaction(db, {
    sessionID,
    patch: session => {
      const current = readSessionDelegationMetadata(session)
      return { delegation: { ...current, ...update(current) } }
    },
  }))
}

async function worktreePaths(cwd: string, baseHead: string, selected?: string[]) {
  // Full scans exclude shared dependencies. A conflict check must also see
  // ignored files that now occupy one of the exact destinations.
  const flags = selected ? ["--literal-pathspecs"] : []
  const batches = selected
    ? [...gitPathBatches(selected, file => file)]
    : [[".", ...SHARED_DEPENDENCY_DIRS.map((dir) => `:(exclude)${dir}`)]]
  async function list(args: string[]) {
    const records: string[] = []
    for (const specs of batches) {
      const result = await hostGit([...flags, ...args, "--", ...specs], { cwd })
      if (result.exitCode !== 0) {
        throw new Error(`Cannot enumerate worktree changes with git ${args[0]}: ${result.stderr.toString().trim()}`)
      }
      for (const record of result.text().split("\0")) if (record) records.push(record)
    }
    return records
  }
  const [tracked, others] = await joinAll([
    list(["diff", "--no-renames", "--name-status", "-z", baseHead]),
    list(["ls-files", "--others", "-z", ...(selected ? [] : ["--exclude-standard"])]),
  ])
  const paths = new Set<string>()
  const deleted = new Set<string>()
  const untracked = new Set(others)
  // With rename detection off each status has exactly one NUL-delimited path.
  for (let i = 0; i < tracked.length; i += 2) {
    const file = tracked[i + 1]
    if (!file) throw new Error("Incomplete worktree path from git diff")
    paths.add(file)
    // A staged deletion may now be occupied by an eligible untracked file.
    if (tracked[i] === "D" && !untracked.has(file)) deleted.add(file)
  }
  for (const file of untracked) paths.add(file)
  return { paths, deleted, untracked }
}

async function worktreeChanges(
  worktreeDir: string,
  baseHead: string,
  baseline: Record<string, string>,
): Promise<WorktreeStatusEntry[]> {
  return scanWorktreeFiles(worktreeDir, await worktreePaths(worktreeDir, baseHead), baseline)
}

async function scanWorktreeFiles(
  worktreeDir: string,
  { paths, untracked }: Awaited<ReturnType<typeof worktreePaths>>,
  baseline: Record<string, string>,
) {
  // A file restored to the Git version can still differ from the inherited
  // workspace or the last retained apply, even with a clean index.
  for (const file of Object.keys(baseline)) paths.add(file)
  const candidates = [...paths].filter((file) => file && !isSharedDependencyRelPath(file)).sort()
  const results = await mapBounded(candidates, WORKTREE_HASH_CONCURRENCY, async file => {
    const absolute = path.resolve(worktreeDir, file)
    if (!Filesystem.contains(worktreeDir, absolute)) throw new Error(`Invalid worktree path: ${file}`)
    const digest = await computeWorktreeFileDigest(absolute)
    if (Object.hasOwn(baseline, file) && baseline[file] === digest) return
    return { path: file, digest, untracked: untracked.has(file) }
  })
  return results.filter(entry => entry !== undefined)
}

function worktreeVersions(entries: WorktreeStatusEntry[]) {
  return Object.fromEntries(entries.map((entry) => [entry.path, entry.digest]))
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

  try {
    const parentBaselineDigests = await syncParentDirtyWorkspaceToWorktree(resolvedBase, worktreeDir, baseHead)
    await linkSharedDependencyDirs(resolvedBase, worktreeDir)

    // Local configuration and runtime bootstrap files belong to the child baseline.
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
      fn: async () => worktreeVersions(await worktreeChanges(worktreeDir, baseHead, {})),
    })

    ensureWorktreeDeletionCleanupListener()
    return { worktreeDir, baseWorktree: resolvedBase, baseHead, baselineDigests, parentBaselineDigests }
  } catch (error) {
    return rollbackCreatedWorktree(worktreeDir, error, () => removeSubagentWorktree(resolvedBase, worktreeDir))
  }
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
          ? `${sliceUtf16(text, 0, MAX_UNTRACKED_FILE_PREVIEW_CHARS)}\n...[untracked file truncated at ${MAX_UNTRACKED_FILE_PREVIEW_CHARS} chars]`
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

  const [headRes, branchRes, changes] = await joinAll([
    hostGit(["rev-parse", "--verify", "HEAD"], { cwd: worktreeDir, timeoutProfile: "fast" }),
    hostGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: worktreeDir, timeoutProfile: "fast" }),
    worktreeChanges(worktreeDir, baseHead ?? "HEAD", worktreeBaseline(delegation)),
  ])
  const currentHead = headRes.exitCode === 0 ? headRes.text().trim() || null : null
  const branchRaw = branchRes.exitCode === 0 ? branchRes.text().trim() : ""
  const branch = branchRaw && branchRaw !== "HEAD" ? branchRaw : null

  const commits: SubagentWorktreeCommit[] = []
  const baseHeadUnknown = baseHead === null
  if (baseHead && currentHead && baseHead !== currentHead) {
    const revListRes = await hostGit(["rev-list", "--reverse", "--format=%H\t%s", `${baseHead}..HEAD`], {
      cwd: worktreeDir,
      timeoutProfile: "fast",
    })
    if (revListRes.exitCode === 0) {
      for (const line of revListRes.text().split(/\r?\n/)) {
        if (!line || line.startsWith("commit ")) continue
        const tab = line.indexOf("\t")
        if (tab <= 0) continue
        commits.push({ sha: line.slice(0, tab), subject: line.slice(tab + 1) })
      }
    }
  }

  const changedFiles = changes.map((entry) => entry.path)
  const untrackedFiles = changes.filter((entry) => entry.untracked).map((entry) => entry.path)
  const trackedChangedFiles = changes.filter((entry) => !entry.untracked).map((entry) => entry.path)

  async function readTrackedDiff() {
    let text = ""
    for (const files of gitPathBatches(trackedChangedFiles, file => file)) {
      const result = await hostGit(
        ["--literal-pathspecs", "-c", "core.quotePath=false", "diff", "--no-renames", baseHead ?? "HEAD", "--", ...files],
        { cwd: worktreeDir, timeoutProfile: "default" },
      )
      if (result.exitCode !== 0) throw new Error(`Cannot read worktree diff: ${result.stderr.toString().trim()}`)
      text += result.text()
      if (text.length > MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS) break
    }
    return text.replace(/\r?\n$/, "")
  }
  const [trackedDiff, untrackedDiff] = await joinAll([
    readTrackedDiff(),
    untrackedFiles.length > 0 ? readUntrackedFilePreviews(worktreeDir, untrackedFiles) : Promise.resolve(""),
  ])
  const rawDiff = [trackedDiff, untrackedDiff].filter(Boolean).join("\n\n")
  const source = sliceUtf16(rawDiff, 0, MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS)
  const redacted = redactInlinePayloads(source)
  const preview = sliceUtf16(redacted, 0, MAX_WORKTREE_DIFF_PREVIEW_CHARS)
  const diffPreview = preview.length < redacted.length
    ? `${preview}\n...[diff preview truncated at ${MAX_WORKTREE_DIFF_PREVIEW_CHARS} chars]`
    : source.length < rawDiff.length
      ? `${preview}\n...[diff source truncated at ${MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS} chars]`
      : preview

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

function consumeActionResult(run: ManagedSubagentRunSnapshot, delivery: Tool.Context["delivery"]) {
  BackgroundWakeup.collectSubagentResults(run.parentSessionID, [run], SubagentRuntime.bindManagedRunConsumption(run), delivery)
}

/**
 * Stops a running subagent while preserving its isolated worktree and all
 * uncommitted/committed artifacts. When the child had already settled before
 * cancellation, reports `cancelled: false, already_settled: true` truthfully.
 */
export async function cancelManagedSubagent(input: {
  readonly delivery?: Tool.Context["delivery"]
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
}): Promise<SubagentCancelReceipt> {
  const { delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const { snapshot, cancelled } = await SubagentRuntime.cancelManagedRun(input)
  const worktree = await inspectSubagentWorktree(delegation)
  consumeActionResult(snapshot, input.delivery)
  return {
    kind: "cancelled",
    session_id: snapshot.sessionID,
    status: snapshot.status,
    cancelled,
    already_settled: !cancelled,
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
  readonly delivery?: Tool.Context["delivery"]
  readonly parentSessionID: string
  readonly sessionID: string
  readonly reason?: string
}): Promise<SubagentDiscardReceipt> {
  const { child, delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  const { snapshot } = await SubagentRuntime.cancelManagedRun({
    parentSessionID: input.parentSessionID,
    sessionID: input.sessionID,
    reason: input.reason ?? `Discarded by parent session ${input.parentSessionID}`,
  })
  if (delegation.worktreeIsolation !== true) {
    consumeActionResult(snapshot, input.delivery)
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
  updateWorktree(child.id, () => ({
    worktreeState: "discarded" satisfies SubagentWorktreeState,
    discardedAt: Date.now(),
  }))
  consumeActionResult(snapshot, input.delivery)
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
  readonly delivery?: Tool.Context["delivery"]
  readonly parentSessionID: string
  readonly sessionID: string
  readonly signal: AbortSignal
  readonly messageID?: string
  readonly cleanup?: boolean
  readonly sandboxPolicy?: z.input<typeof Sandbox.SandboxPolicySchema>
}): Promise<SubagentApplyReceipt> {
  input.signal.throwIfAborted()
  const { child, delegation } = await assertOwnedChildSession(input.parentSessionID, input.sessionID)
  function settledRun() {
    const run = SubagentRuntime.getManagedRun(input.parentSessionID, input.sessionID)
    if (run?.status === "running") {
      throw new Error(
        `Subagent session '${input.sessionID}' is still running; call delegate_agent with action='wait' or action='cancel' before applying its worktree.`,
      )
    }
    return run
  }
  let run = settledRun()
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

  const baselineDigests = worktreeBaseline(delegation)
  const parentBaselineDigests = parentBaseline(delegation)

  const changes = await worktreeChanges(worktreeDir, baseHead, baselineDigests)
  const ops = changes.map(({ path: relPath, digest: worktreeDigest }) => {
    const sourceAbs = path.resolve(worktreeDir, relPath)
    const targetAbs = path.resolve(baseWorktree, relPath)
    if (
      !Filesystem.contains(worktreeDir, sourceAbs) ||
      !Filesystem.contains(baseWorktree, targetAbs) ||
      Filesystem.normalizeForCompare(targetAbs) === Filesystem.normalizeForCompare(baseWorktree)
    ) {
      throw new Error(`Refusing to apply path '${relPath}' escaping parent workspace '${baseWorktree}'.`)
    }
    if (input.sandboxPolicy) {
      Sandbox.assertFileWriteAllowed(input.sandboxPolicy, targetAbs)
    }
    return { relPath, sourceAbs, targetAbs, worktreeDigest }
  })
  const applied = worktreeVersions(changes)
  const compareToHead = ops.filter((op) => !Object.hasOwn(parentBaselineDigests, op.relPath)).map((op) => op.relPath)
  let checkpointWarning: string | undefined
  const appliedFiles: string[] = []
  const deletedFiles: string[] = []
  const conflicts = await FileTime.withLocks(
    ops.map((op) => op.targetAbs),
    async (queued) => {
      // A queued deletion can become a write, or new files can appear outside
      // the locked set. Reconcile against the entire proposed child baseline.
      if (queued) {
        run = settledRun()
        const revised = await worktreeChanges(worktreeDir, baseHead, { ...baselineDigests, ...applied })
        input.signal.throwIfAborted()
        if (revised.length) return revised.map(({ path }) => ({
          path, reason: "Isolated worktree changed while waiting to apply",
        }))
      }
      // The writer ahead of us can change a clean path while we wait for its lock.
      const changed = compareToHead.length ? (await worktreePaths(baseWorktree, baseHead, compareToHead)).paths : undefined
      const detectedConflicts: SubagentApplyConflict[] = []
      const pending: typeof ops = []
      const directories = new Set<string>()
      let physicalRoot: string | undefined
      for (const op of ops) {
        const current = await computeWorktreeFileDigest(op.targetAbs)
        if (current === op.worktreeDigest) continue
        // A literal Git query can list a directory's children or miss a file
        // occupying an ancestor. Neither shape can accept a leaf update.
        if (current === "<dir>" || op.worktreeDigest === "<dir>" ||
            current === "<special>" || op.worktreeDigest === "<special>") {
          detectedConflicts.push({ path: op.relPath, reason: "A directory or special entry conflicts with the file change" })
          continue
        }
        if (current === "<deleted>") {
          // The project itself may have been opened through a directory alias.
          physicalRoot ??= await fs.realpath(baseWorktree)
          if (!(await existingRewindDirectory(path.join(physicalRoot, op.relPath), directories))) {
            detectedConflicts.push({ path: op.relPath, reason: "An ancestor of this file is not a directory in the parent workspace" })
            continue
          }
        }
        const known = Object.hasOwn(parentBaselineDigests, op.relPath)
        if (known ? current === parentBaselineDigests[op.relPath] : !changed?.has(op.relPath)) {
          pending.push(op)
          continue
        }
        detectedConflicts.push({
          path: op.relPath,
          reason: current === "<deleted>"
            ? "File was concurrently deleted in parent workspace after subagent spawn"
            : known
              ? "File was concurrently modified in parent workspace after subagent spawn"
              : "File was concurrently created or modified in parent workspace after subagent spawn",
        })
      }
      // Finish the entire batch and its checkpoint once publication starts.
      input.signal.throwIfAborted()
      if (detectedConflicts.length > 0) {
        return detectedConflicts
      }

      const checkpointFiles: FileCheckpointChange[] = []

      for (const op of pending) {
        const beforeStat = await fs.lstat(op.targetAbs).catch(() => undefined)
        const existedBefore = Boolean(beforeStat)
        const beforeBytes =
          beforeStat?.isFile() && beforeStat.size <= FileCheckpoints.MAX_SINGLE_FILE_BYTES
            ? await fs.readFile(op.targetAbs).catch(() => undefined)
            : undefined

        if (op.worktreeDigest === "<deleted>") {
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
            checkpointFiles.push({ filePath: op.targetAbs, existedBefore, beforeBytes, ...FileCheckpoints.afterImage(afterBytes) })
          }
        }
      }

      if (input.messageID && pending.length) {
        checkpointWarning = await FileCheckpoints.recordCommitted({
          sessionID: input.parentSessionID,
          messageID: input.messageID,
          tool: "delegate_agent",
          files: checkpointFiles,
        }, pending.length)
      }
      return []
    },
    input.signal,
  )

  const status = run?.status ?? "completed"
  if (conflicts.length > 0) {
    return {
      kind: "apply_conflict",
      applied: false,
      session_id: child.id,
      status,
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
    updateWorktree(child.id, () => ({
      worktreeState: "applied" satisfies SubagentWorktreeState,
      appliedAt: Date.now(),
    }))
  } else if (ops.length) {
    updateWorktree(child.id, current => ({
      worktreeBaselineDigests: { ...worktreeBaseline(current), ...applied },
      worktreeParentBaselineDigests: { ...parentBaseline(current), ...applied },
    }))
  }

  if (run) consumeActionResult(run, input.delivery)
  return {
    kind: "applied",
    applied: true,
    session_id: child.id,
    status,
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
