import { worktreeChanges } from "./subagent-worktree-scan"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { gitPathBatches, hostGit } from "@/util/git"
import { redactInlinePayloads } from "@/util/inline-base64"
import { joinAll } from "@/util/queue"
import { decodeUtf8Prefix, sliceUtf16 } from "@/util/utf8"

const MAX_WORKTREE_DIFF_PREVIEW_CHARS = 16_000
const MAX_WORKTREE_DIFF_REDACTION_WINDOW_CHARS = MAX_WORKTREE_DIFF_PREVIEW_CHARS * 8
const MAX_UNTRACKED_FILE_PREVIEW_CHARS = 2_000
const MAX_UNTRACKED_PREVIEW_READ_BYTES = 8 * 1024

export type SubagentWorktreeState = "active" | "discarded" | "applied"

export interface SessionLocalDelegationMetadata {
  kind?: unknown
  profileID?: unknown
  parentAgent?: unknown
  parentMessageID?: unknown
  parentToolCallID?: unknown
  parentDirectory?: unknown
  background?: unknown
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

const SubagentWorktreeCommitSchema = z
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

export function readSessionDelegationMetadata(session: { metadata?: Record<string, unknown> }): SessionLocalDelegationMetadata {
  const rawDelegation =
    session.metadata && typeof session.metadata === "object" && "delegation" in session.metadata
      ? (session.metadata as { delegation?: unknown }).delegation
      : undefined
  return rawDelegation && typeof rawDelegation === "object" ? (rawDelegation as SessionLocalDelegationMetadata) : {}
}

export function worktreeBaseline(delegation: SessionLocalDelegationMetadata): Record<string, string> {
  const value = delegation.worktreeBaselineDigests
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string> : {}
}

export function parentBaseline(delegation: SessionLocalDelegationMetadata): Record<string, string> {
  const value = delegation.worktreeParentBaselineDigests
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string> : worktreeBaseline(delegation)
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
