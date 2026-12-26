import { execFileSync } from "node:child_process"
import fsSync from "node:fs"
import path from "node:path"
import { type Database, sql } from "@/storage/db"
import { COMMIT_SHA_REGEX } from "./tree-cache"
import { GenomeGitError, GenomeRepositoryCorruptError } from "./types"

export function gitEnv(): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "OpenCorvus Genome",
    GIT_AUTHOR_EMAIL: "genome@opencorvus.local",
    GIT_COMMITTER_NAME: "OpenCorvus Genome",
    GIT_COMMITTER_EMAIL: "genome@opencorvus.local",
  }
}

function sanitizeGitErrorMessage(command: string, error: unknown): string {
  const err = error as { stderr?: string | Buffer; message?: string }
  const stderr =
    typeof err?.stderr === "string"
      ? err.stderr
      : Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString("utf8")
        : ""
  const detail = (stderr || err?.message || "git command failed").trim().replace(/\s+/g, " ").slice(0, 240)
  return `Genome git ${command} failed: ${detail}`
}

export function runGitPlumbingSync(repoDir: string, args: string[], input?: string | Buffer): string {
  const gitArgs = process.platform === "win32" ? ["-c", "core.longpaths=true", ...args] : args
  try {
    const out = execFileSync("git", gitArgs, {
      cwd: repoDir,
      env: gitEnv(),
      input,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
    })
    return out.trim()
  } catch (error) {
    const command = args.find((arg) => !arg.startsWith("-")) ?? "plumbing"
    throw new GenomeGitError({
      repoPath: repoDir,
      command,
      message: sanitizeGitErrorMessage(command, error),
    })
  }
}

export interface CandidateRefEntry {
  ref: string
  operationID: string
  sha: string
}

export function listCandidateReferences(repo: string): CandidateRefEntry[] {
  if (!fsSync.existsSync(path.join(repo, ".git"))) return []
  const refs = runGitPlumbingSync(repo, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/rsi/candidates/"])
  const entries: CandidateRefEntry[] = []
  for (const line of refs.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const space = trimmed.indexOf(" ")
    if (space <= 0) continue
    const ref = trimmed.slice(0, space)
    const sha = trimmed.slice(space + 1)
    if (!COMMIT_SHA_REGEX.test(sha)) continue
    const match = /^refs\/rsi\/candidates\/([0-9a-f-]{36})\/(?:[a-f0-9]{40}|staging-[0-9a-f-]{36})$/.exec(ref)
    if (!match) continue
    entries.push({ ref, operationID: match[1]!, sha })
  }
  return entries
}

export function findUnretainedCandidateReferences(
  db: Database.TxOrDb,
  scopeKey: string,
  entries: readonly CandidateRefEntry[],
): CandidateRefEntry[] {
  const orphan: CandidateRefEntry[] = []
  for (const entry of entries) {
    const retained =
      db.get(sql`SELECT 1 FROM rsi_operation WHERE id=${entry.operationID} AND scope_key=${scopeKey} AND state IN ('queued','running','cancelling','reconciling','staged')
 UNION ALL SELECT 1 FROM rsi_genome_generation WHERE scope_key=${scopeKey} AND commit_sha=${entry.sha}
 UNION ALL SELECT 1 FROM rsi_activation WHERE scope_key=${scopeKey} AND commit_sha=${entry.sha} LIMIT 1`)
    if (!retained) orphan.push(entry)
  }
  return orphan
}

export function deleteCandidateReferences(repo: string, entries: readonly CandidateRefEntry[]): void {
  if (!entries.length || !fsSync.existsSync(path.join(repo, ".git"))) return
  const payload = entries.map((entry) => `delete ${entry.ref} ${entry.sha}\n`).join("")
  runGitPlumbingSync(repo, ["update-ref", "--stdin"], payload)
}

export function gitTreeOID(repo: string, sha: string) {
  return runGitPlumbingSync(repo, ["rev-parse", "--verify", sha + "^{tree}"])
}
function quoteFastImportPath(cleanPath: string): string {
  const escaped = cleanPath
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")
  return `"${escaped}"`
}

/**
 * Pure Git object-store commit creation in O(1) subprocesses via `git fast-import`:
 * writes all blobs, recursive trees, parent links, and commit metadata in a single stream,
 * then atomically updates the candidate reference via `git update-ref --stdin`.
 * Never touches a shared working directory or `.git/index`, eliminating cross-process checkout races.
 */
export function createGitCommitPlumbing(input: {
  repoDir: string
  tree: ReadonlyMap<string, string>
  parentCommits: readonly string[]
  message: string
  operationID?: string
}): string {
  const stagingRef = input.operationID
    ? `refs/rsi/candidates/${input.operationID}/staging-${crypto.randomUUID()}`
    : `refs/rsi/tmp/${crypto.randomUUID()}`
  const timestamp = `${Math.floor(Date.now() / 1000)} +0000`
  const messageBuf = Buffer.from(input.message, "utf8")
  const chunks: Buffer[] = [
    Buffer.from(
      `commit ${stagingRef}\n` +
        `mark :1\n` +
        `author OpenCorvus RSI <rsi@opencorvus.local> ${timestamp}\n` +
        `committer OpenCorvus RSI <rsi@opencorvus.local> ${timestamp}\n` +
        `data ${messageBuf.length}\n`,
      "utf8",
    ),
    messageBuf,
    Buffer.from("\n", "utf8"),
  ]

  const validParents = input.parentCommits.filter((parent) => COMMIT_SHA_REGEX.test(parent))
  if (validParents.length > 0) {
    chunks.push(Buffer.from(`from ${validParents[0]!}\n`, "utf8"))
    for (let i = 1; i < validParents.length; i++) {
      chunks.push(Buffer.from(`merge ${validParents[i]!}\n`, "utf8"))
    }
  }
  chunks.push(Buffer.from("deleteall\n", "utf8"))

  for (const [rawPath, content] of [...input.tree.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const clean = rawPath.replaceAll("\\", "/").replace(/^\/+/, "")
    if (!clean) continue
    const contentBuf = Buffer.from(content, "utf8")
    chunks.push(Buffer.from(`M 100644 inline ${quoteFastImportPath(clean)}\ndata ${contentBuf.length}\n`, "utf8"))
    chunks.push(contentBuf)
    chunks.push(Buffer.from("\n", "utf8"))
  }
  chunks.push(Buffer.from("get-mark :1\ndone\n", "utf8"))

  const commitSha = runGitPlumbingSync(
    input.repoDir,
    ["-c", "core.protectNTFS=false", "fast-import", "--quiet"],
    Buffer.concat(chunks),
  )
  if (!COMMIT_SHA_REGEX.test(commitSha)) {
    throw new Error(`git fast-import returned invalid commit SHA: ${JSON.stringify(commitSha)}`)
  }
  if (input.operationID) {
    const ref = "refs/rsi/candidates/" + input.operationID + "/" + commitSha
    try {
      runGitPlumbingSync(
        input.repoDir,
        ["update-ref", "--stdin"],
        `update ${ref} ${commitSha}\ndelete ${stagingRef} ${commitSha}\n`,
      )
    } catch (error) {
      try {
        runGitPlumbingSync(input.repoDir, ["update-ref", "-d", stagingRef, commitSha])
      } catch {}
      throw new GenomeRepositoryCorruptError({
        scopeKey: input.operationID,
        repoPath: input.repoDir,
        message: `Unreadable candidate reference: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  } else {
    runGitPlumbingSync(input.repoDir, ["update-ref", "-d", stagingRef, commitSha])
  }
  return commitSha
}
