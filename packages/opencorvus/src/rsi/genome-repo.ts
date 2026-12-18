import { execFileSync } from "node:child_process"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import Ajv from "ajv"
import { createTwoFilesPatch } from "diff"
import { transform as transformTypeScript } from "sucrase"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import {
  acquireControlLease,
  assertControlLeaseInTransaction,
  releaseControlLease,
  releaseControlLeaseInTransaction,
  type ControlLeaseFence,
} from "@/engine/control-lease"
import { Identifier } from "@/id/id"
import { DeclarativeHooks } from "@/hooks"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { ProjectTable } from "@/project/project.sql"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Skill } from "@/skill/skill"
import { Database, and, desc, eq, inArray, sql } from "@/storage/db"
import { GLOBAL_TOOL_ID_SET } from "@/tool/tool-id-catalog"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { hostGit } from "@/util/git"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { Token } from "@/util/token"
import { NamedError } from "@opencorvus-ai/util/error"
import { RsiAuditLog } from "./audit-log"
import { emitRsiGenomeEvolved } from "./events"
import { DEFAULT_META_POLICY } from "./factory-assets"
import {
  RsiGenomeGenerationTable,
  RsiGenomePointerTable,
  RsiSkillTelemetryTable,
  type RsiChangedAssetRecord,
  type RsiCriticVerdict,
  type RsiEvaluationStatus,
  type RsiGenerationOrigin,
  type RsiGenerationStatus,
} from "./rsi.sql"
import { COMMIT_SHA_REGEX, GenomeTreeCache, type SessionGenomePin } from "./tree-cache"
import {
  GenomeBudgetExhaustedError,
  GenomeConflictError,
  GenomeManifestSchema,
  GenomeMetaPolicySchema,
  GenomeMicroToolSpecSchema,
  GenomeRepositoryCorruptError,
  RsiGenerationItemSchema,
  RsiPointerSummarySchema,
  classifyGenomeAssetPath,
  rsiScopeKey,
  type GenomeManifest,
  type GenomeMetaPolicy,
  type RsiAssetKind,
  type RsiAuditActor,
  type RsiAuditLogItem,
  type RsiGenerationItem,
  type RsiGenomeEvolvedEvent,
  type RsiPointerSummary,
  type RsiScope,
  type RsiTier,
} from "./types"

function extractModulesFromChangedAssets(changed: readonly RsiChangedAssetRecord[]): RsiAssetKind[] {
  return [...new Set(changed.map((item) => item.kind))]
}

function buildDefaultVersionNotes(input: {
  title: string
  hypothesis: string
  changedAssets: readonly RsiChangedAssetRecord[]
  explicit?: string | null
}): string {
  const explicit = input.explicit?.trim()
  if (explicit) return explicit.slice(0, 4000)
  const grouped = new Map<RsiAssetKind, string[]>()
  for (const item of input.changedAssets) {
    const list = grouped.get(item.kind) ?? []
    list.push(`${item.action} ${item.key}`)
    grouped.set(item.kind, list)
  }
  const moduleSummary = [...grouped.entries()]
    .map(([kind, items]) => `[${kind}] ${items.slice(0, 4).join(", ")}${items.length > 4 ? ` (+${items.length - 4})` : ""}`)
    .join(" | ")
  const base = input.hypothesis.trim() || input.title.trim()
  return (moduleSummary ? `${base}\n${moduleSummary}` : base).slice(0, 4000)
}

const log = Log.create({ service: "rsi.genome-repo" })

const MAX_PROMPT_OVERRIDE_BYTES = 64 * 1024
const PUBLISH_LEASE_MS = 60_000

const ajvValidator = new Ajv({ strict: false, allErrors: true })

export const GenomeSmokeBootError = NamedError.create(
  "GenomeSmokeBootError",
  z.object({
    scopeKey: z.string(),
    code: z.enum([
      "invalid_manifest",
      "illegal_path",
      "tier_exceeded",
      "budget_exceeded",
      "invalid_prompt",
      "invalid_skill",
      "invalid_hook",
      "invalid_micro_tool",
      "unsanitized_global_asset",
      "generation_not_promotable",
      "generation_never_activated",
    ]),
    message: z.string(),
  }),
)

const repoLocks = new Map<string, Promise<unknown>>()
const pointerChangeListeners = new Set<(event: { scopeKey: string; scope: RsiScope; projectID: string | null }) => void>()
const MAX_RECORDED_HEALTH_OCCURRENCES = 512
const recordedHealthOccurrences = new Set<string>()

function gitEnv(): Record<string, string> {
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

function runGitPlumbingSync(repoDir: string, args: string[], input?: string | Buffer): string {
  const out = execFileSync("git", args, {
    cwd: repoDir,
    env: gitEnv(),
    input,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  })
  return out.trim()
}

interface TreeDirNode {
  files: Map<string, string> // filename -> blobSha
  dirs: Map<string, TreeDirNode> // dirname -> child node
}

function writeTreeNodePlumbing(repoDir: string, node: TreeDirNode): string {
  const lines: string[] = []
  for (const [name, blobSha] of [...node.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`100644 blob ${blobSha}\t${name}`)
  }
  for (const [name, child] of [...node.dirs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const childTreeSha = writeTreeNodePlumbing(repoDir, child)
    lines.push(`040000 tree ${childTreeSha}\t${name}`)
  }
  const treeInput = lines.length > 0 ? `${lines.join("\n")}\n` : ""
  return runGitPlumbingSync(repoDir, ["mktree"], treeInput)
}

/**
 * Pure Git object-store commit creation: hashes blobs, builds recursive trees via `git mktree`,
 * creates commit via `git commit-tree`, and updates a candidate ref atomically via `git update-ref`.
 * Never touches a shared working directory or `.git/index`, eliminating cross-process checkout races.
 */
function createGitCommitPlumbing(input: {
  repoDir: string
  tree: ReadonlyMap<string, string>
  parentCommits: readonly string[]
  message: string
}): string {
  const root: TreeDirNode = { files: new Map(), dirs: new Map() }
  for (const [rawPath, content] of [...input.tree.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const clean = rawPath.replaceAll("\\", "/").replace(/^\/+/, "")
    if (!clean) continue
    const blobSha = runGitPlumbingSync(input.repoDir, ["hash-object", "-w", "--stdin"], content)
    const segments = clean.split("/")
    let current = root
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!
      let next = current.dirs.get(seg)
      if (!next) {
        next = { files: new Map(), dirs: new Map() }
        current.dirs.set(seg, next)
      }
      current = next
    }
    current.files.set(segments[segments.length - 1]!, blobSha)
  }

  const rootTreeSha = writeTreeNodePlumbing(input.repoDir, root)
  const commitArgs = ["commit-tree", rootTreeSha]
  for (const parent of input.parentCommits) {
    if (COMMIT_SHA_REGEX.test(parent)) {
      commitArgs.push("-p", parent)
    }
  }
  commitArgs.push("-m", input.message)
  const commitSha = runGitPlumbingSync(input.repoDir, commitArgs)
  if (!COMMIT_SHA_REGEX.test(commitSha)) {
    throw new Error(`git commit-tree returned invalid commit SHA: ${JSON.stringify(commitSha)}`)
  }
  runGitPlumbingSync(input.repoDir, ["update-ref", `refs/heads/gen-${commitSha.slice(0, 12)}`, commitSha])
  return commitSha
}

function totalTreeBytes(tree: ReadonlyMap<string, string>): number {
  let bytes = 0
  for (const [k, v] of tree.entries()) {
    if (k === "genome.json") continue
    bytes += Buffer.byteLength(v, "utf8")
  }
  return bytes
}

function totalTreeTokens(tree: ReadonlyMap<string, string>): number {
  let tokens = 0
  for (const [k, v] of tree.entries()) {
    if (k === "genome.json") continue
    tokens += Token.estimate(v)
  }
  return tokens
}

export function estimateTreeTokenDeltaPct(
  beforeTree: ReadonlyMap<string, string>,
  afterTree: ReadonlyMap<string, string>,
): number {
  const beforeTokens = totalTreeTokens(beforeTree)
  const afterTokens = totalTreeTokens(afterTree)
  if (beforeTokens === 0) return afterTokens === 0 ? 0 : 100
  return Number((((afterTokens - beforeTokens) / beforeTokens) * 100).toFixed(2))
}

export function diffGenomeTrees(
  beforeTree: ReadonlyMap<string, string>,
  afterTree: ReadonlyMap<string, string>,
): string {
  const allKeys = new Set([...beforeTree.keys(), ...afterTree.keys()])
  allKeys.delete("genome.json")
  const patches: string[] = []
  for (const key of [...allKeys].sort()) {
    const prev = beforeTree.get(key) ?? ""
    const next = afterTree.get(key) ?? ""
    if (prev === next) continue
    patches.push(createTwoFilesPatch(`a/${key}`, `b/${key}`, prev, next, "", "", { context: 3 }))
  }
  return patches.join("\n")
}

function computeChangedAssets(
  beforeTree: ReadonlyMap<string, string>,
  afterTree: ReadonlyMap<string, string>,
): { changed: RsiChangedAssetRecord[]; maxRequiredTier: RsiTier; netBytesDelta: number } {
  const allKeys = new Set([...beforeTree.keys(), ...afterTree.keys()])
  allKeys.delete("genome.json")
  const changed: RsiChangedAssetRecord[] = []
  let maxRequiredTier: RsiTier = 1
  let netBytesDelta = 0

  for (const key of [...allKeys].sort()) {
    const prev = beforeTree.get(key)
    const next = afterTree.get(key)
    if (prev === next) continue

    let microToolReadonly = true
    let hookHasExecutableCommand = false
    if (key.startsWith("micro-tools/")) {
      const base = key.replace(/\.(json|ts)$/, "")
      const specRaw = afterTree.get(`${base}.json`) ?? beforeTree.get(`${base}.json`)
      if (specRaw) {
        try {
          const parsed = JSON.parse(specRaw) as { readonly?: boolean }
          if (parsed.readonly === false) microToolReadonly = false
        } catch {}
      }
    } else if (key === "hooks/hooks.json") {
      // Any hooks file change that adds/modifies executable shell commands or blocking hooks requires Tier 4.
      const inspectRaw = next ?? prev
      if (inspectRaw) {
        try {
          const parsed = DeclarativeHooks.DeclarativeHooksFileSchema.parse(JSON.parse(inspectRaw))
          for (const entries of Object.values(parsed.hooks)) {
            if (!entries) continue
            for (const entry of entries) {
              const kind = entry.type ?? (entry.url && !entry.command ? "http" : "command")
              if (kind === "command" || entry.fail_closed === true || entry.async !== true) {
                hookHasExecutableCommand = true
              }
            }
          }
        } catch {
          hookHasExecutableCommand = true
        }
      }
    }

    const classified = classifyGenomeAssetPath(key, { microToolReadonly, hookHasExecutableCommand })
    if (classified.tier > maxRequiredTier) maxRequiredTier = classified.tier
    const prevBytes = prev !== undefined ? Buffer.byteLength(prev, "utf8") : 0
    const nextBytes = next !== undefined ? Buffer.byteLength(next, "utf8") : 0
    const bytesDelta = nextBytes - prevBytes
    netBytesDelta += bytesDelta
    changed.push({
      kind: classified.kind,
      key,
      action: prev === undefined ? "added" : next === undefined ? "deleted" : "modified",
      bytesDelta,
    })
  }
  return { changed, maxRequiredTier, netBytesDelta }
}

function assertGlobalGenomeSanitized(scopeKey: string, files: Iterable<[string, string]>) {
  const projectRoots = Database.use((db) =>
    db
      .select({ worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .all()
      .map((row) => row.worktree)
      .filter((w) => Boolean(w && w !== "/")),
  )
  const windowsAbsPath = /\b[A-Za-z]:\\(?:Users|home|var|opt|srv|projects|repos|work|myhexin)[^\s"'`]*/i
  const posixUserPath = /\/(?:Users|home)\/[A-Za-z0-9._-]+\/[^\s"'`]+/

  for (const [relPath, content] of files) {
    if (relPath === "genome.json") continue
    if (sanitizeMemoryText(content) !== content) {
      throw new GenomeSmokeBootError({
        scopeKey,
        code: "unsanitized_global_asset",
        message: `Global Genome asset ${relPath} contains unredacted credentials or inline secret material`,
      })
    }
    if (windowsAbsPath.test(content) || posixUserPath.test(content)) {
      throw new GenomeSmokeBootError({
        scopeKey,
        code: "unsanitized_global_asset",
        message: `Global Genome asset ${relPath} leaks an absolute host filesystem path`,
      })
    }
    for (const worktree of projectRoots) {
      const normalized = worktree.replaceAll("\\", "/")
      if (normalized.length >= 8 && (content.includes(worktree) || content.includes(normalized))) {
        throw new GenomeSmokeBootError({
          scopeKey,
          code: "unsanitized_global_asset",
          message: `Global Genome asset ${relPath} leaks registered project path ${normalized}`,
        })
      }
    }
  }
}

export function verifyGenomeSmokeBoot(input: {
  scopeKey: string
  scope: RsiScope
  beforeTree: ReadonlyMap<string, string>
  candidateTree: ReadonlyMap<string, string>
  manifest: GenomeManifest
  allowManualBudgetBypass?: boolean
}): { changedAssets: RsiChangedAssetRecord[]; requiredTier: RsiTier; policy: GenomeMetaPolicy } {
  const parsedManifest = GenomeManifestSchema.safeParse(input.manifest)
  if (!parsedManifest.success) {
    throw new GenomeSmokeBootError({
      scopeKey: input.scopeKey,
      code: "invalid_manifest",
      message: `Invalid genome.json manifest: ${parsedManifest.error.message}`,
    })
  }

  // Always validate candidate meta/policy.json schema if present, but enforce edit/byte
  // budgets strictly against the prior active tree's policy so a candidate cannot raise
  // its own budget limit inside the same commit (P0-10).
  const rawCandidatePolicy = input.candidateTree.get("meta/policy.json")
  if (rawCandidatePolicy !== undefined) {
    try {
      GenomeMetaPolicySchema.parse(JSON.parse(rawCandidatePolicy))
    } catch (error) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "invalid_manifest",
        message: `Invalid meta/policy.json: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }
  const rawPriorPolicy = input.beforeTree.get("meta/policy.json")
  let policy = DEFAULT_META_POLICY
  if (rawPriorPolicy !== undefined) {
    try {
      policy = GenomeMetaPolicySchema.parse(JSON.parse(rawPriorPolicy))
    } catch {
      policy = DEFAULT_META_POLICY
    }
  }

  let diffInfo: ReturnType<typeof computeChangedAssets>
  try {
    for (const key of input.candidateTree.keys()) {
      classifyGenomeAssetPath(key)
    }
    diffInfo = computeChangedAssets(input.beforeTree, input.candidateTree)
  } catch (error) {
    throw new GenomeSmokeBootError({
      scopeKey: input.scopeKey,
      code: "illegal_path",
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (diffInfo.maxRequiredTier > input.manifest.tier) {
    throw new GenomeSmokeBootError({
      scopeKey: input.scopeKey,
      code: "tier_exceeded",
      message: `Candidate modifies Tier ${diffInfo.maxRequiredTier} assets but declared Tier ${input.manifest.tier}`,
    })
  }

  const bypassBudget =
    input.allowManualBudgetBypass === true ||
    input.manifest.origin === "seed" ||
    input.manifest.origin === "rollback" ||
    input.manifest.origin === "ablation_prune" ||
    input.manifest.origin === "manual"

  if (!bypassBudget) {
    const logicalAssets = new Set(
      diffInfo.changed.map((item) =>
        item.kind === "micro_tool" ? item.key.replace(/\.(json|ts)$/, "") : item.key,
      ),
    )
    if (logicalAssets.size > policy.max_changed_assets_per_cycle) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "budget_exceeded",
        message: `Edit budget exceeded: changed ${logicalAssets.size} logical assets (limit ${policy.max_changed_assets_per_cycle})`,
      })
    }
    if (diffInfo.netBytesDelta > policy.max_net_byte_growth) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "budget_exceeded",
        message: `Byte growth budget exceeded: +${diffInfo.netBytesDelta} bytes (limit +${policy.max_net_byte_growth})`,
      })
    }
  }

  const microToolIdsJson = new Set<string>()
  const microToolIdsTs = new Set<string>()

  for (const [key, content] of input.candidateTree.entries()) {
    if (key === "genome.json" || key === "meta/policy.json") continue

    if (key.startsWith("prompts/") || key.startsWith("overrides/models/") || key.startsWith("meta/")) {
      if (!content.trim() || content.includes("\0") || Buffer.byteLength(content, "utf8") > MAX_PROMPT_OVERRIDE_BYTES) {
        throw new GenomeSmokeBootError({
          scopeKey: input.scopeKey,
          code: "invalid_prompt",
          message: `Prompt asset ${key} must be non-empty UTF-8 without NUL bytes and <= ${MAX_PROMPT_OVERRIDE_BYTES} bytes`,
        })
      }
      continue
    }

    if (key.startsWith("skills/")) {
      const segments = key.split("/")
      const skillDirName = segments[1]
      if (!skillDirName || segments.length < 3) {
        throw new GenomeSmokeBootError({
          scopeKey: input.scopeKey,
          code: "invalid_skill",
          message: `Skill asset ${key} must reside under skills/<skill-name>/...`,
        })
      }
      if (segments.length === 3 && segments[2] === "SKILL.md") {
        try {
          // Reuse the exact canonical runtime Skill.Definition parser so Smoke Boot never drifts from runtime!
          const md = ConfigMarkdown.parseText(content, `genome:${key}`)
          const def = Skill.Definition.parse(md.data)
          if (def.name !== skillDirName) {
            throw new Error(
              `Frontmatter name ${JSON.stringify(def.name)} must equal directory ${JSON.stringify(skillDirName)}`,
            )
          }
          if (!def.description?.trim()) {
            throw new Error("Skill description cannot be empty")
          }
          if (!md.content.trim()) {
            throw new Error("Skill markdown body cannot be empty")
          }
        } catch (error) {
          throw new GenomeSmokeBootError({
            scopeKey: input.scopeKey,
            code: "invalid_skill",
            message: `Invalid Skill ${key}: ${error instanceof Error ? error.message : String(error)}`,
          })
        }
      }
      continue
    }

    if (key === "hooks/hooks.json") {
      try {
        // Reuse the exact canonical DeclarativeHooks.DeclarativeHooksFileSchema!
        DeclarativeHooks.DeclarativeHooksFileSchema.parse(JSON.parse(content))
      } catch (error) {
        throw new GenomeSmokeBootError({
          scopeKey: input.scopeKey,
          code: "invalid_hook",
          message: `Invalid hooks/hooks.json: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
      continue
    }

    if (key.startsWith("micro-tools/")) {
      const match = /^micro-tools\/([a-z][a-z0-9_]{2,63})\.(json|ts)$/.exec(key)
      if (!match) {
        throw new GenomeSmokeBootError({
          scopeKey: input.scopeKey,
          code: "invalid_micro_tool",
          message: `Micro-tool path ${key} must match micro-tools/<lowercase_id>.(json|ts)`,
        })
      }
      const [, toolID, ext] = match
      if (GLOBAL_TOOL_ID_SET.has(toolID!)) {
        throw new GenomeSmokeBootError({
          scopeKey: input.scopeKey,
          code: "invalid_micro_tool",
          message: `Micro-tool ${JSON.stringify(toolID)} collides with a built-in global Tool ID`,
        })
      }
      if (ext === "json") {
        microToolIdsJson.add(toolID!)
        try {
          const spec = GenomeMicroToolSpecSchema.parse(JSON.parse(content))
          if (spec.id !== toolID) {
            throw new Error(`Spec id ${JSON.stringify(spec.id)} must match filename ${JSON.stringify(toolID)}`)
          }
          if (spec.readonly === false && input.manifest.tier < 4) {
            throw new Error(`Writable micro-tool ${spec.id} requires Tier 4 authorization`)
          }
          // Compile JSON Schema with Ajv so malformed schemas fail Smoke Boot immediately.
          ajvValidator.compile(spec.parameters)
        } catch (error) {
          throw new GenomeSmokeBootError({
            scopeKey: input.scopeKey,
            code: "invalid_micro_tool",
            message: `Invalid micro-tool spec ${key}: ${error instanceof Error ? error.message : String(error)}`,
          })
        }
      } else {
        microToolIdsTs.add(toolID!)
        try {
          if (!content.trim()) throw new Error("Micro-tool script body cannot be empty")
          transformTypeScript(`(async (tools, args) => {\n${content}\n})`, { transforms: ["typescript"] })
        } catch (error) {
          throw new GenomeSmokeBootError({
            scopeKey: input.scopeKey,
            code: "invalid_micro_tool",
            message: `Micro-tool TypeScript compile failed for ${key}: ${error instanceof Error ? error.message : String(error)}`,
          })
        }
      }
    }
  }

  for (const id of new Set([...microToolIdsJson, ...microToolIdsTs])) {
    if (!microToolIdsJson.has(id) || !microToolIdsTs.has(id)) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "invalid_micro_tool",
        message: `Micro-tool ${JSON.stringify(id)} requires both micro-tools/${id}.json and micro-tools/${id}.ts`,
      })
    }
  }

  if (input.scope === "global") {
    const changedPairs = diffInfo.changed
      .filter((item) => item.action !== "deleted")
      .map((item): [string, string] => [item.key, input.candidateTree.get(item.key) ?? ""])
    assertGlobalGenomeSanitized(input.scopeKey, changedPairs)
  }

  return {
    changedAssets: diffInfo.changed,
    requiredTier: diffInfo.maxRequiredTier,
    policy,
  }
}

export namespace GenomeRepository {
  export function isFactoryMode(): boolean {
    return GenomeTreeCache.isFactoryMode()
  }

  export function repoPath(scope: RsiScope, projectID?: string | null): string {
    return GenomeTreeCache.repoPath(scope, projectID)
  }

  export function clearCaches(): void {
    GenomeTreeCache.clearCaches()
  }

  export function onPointerChanged(
    listener: (event: { scopeKey: string; scope: RsiScope; projectID: string | null }) => void,
  ): () => void {
    pointerChangeListeners.add(listener)
    return () => pointerChangeListeners.delete(listener)
  }

  function emitPointerChanged(scopeKey: string, scope: RsiScope, projectID: string | null) {
    GenomeTreeCache.invalidatePointer(scopeKey)
    for (const listener of [...pointerChangeListeners]) {
      try {
        listener({ scopeKey, scope, projectID })
      } catch (error) {
        log.warn("genome pointer listener failed", {
          scopeKey,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  async function gitMustSucceed(repoDir: string, args: string[], profile: "fast" | "default" = "default") {
    const res = await hostGit(args, { cwd: repoDir, env: gitEnv(), timeoutProfile: profile })
    if (res.exitCode !== 0) {
      throw new Error(
        `Genome git ${args.join(" ")} failed (${res.exitCode}): ${res.stderr.toString().trim() || res.text().trim()}`,
      )
    }
    return res.text()
  }

  /**
   * Acquires both an in-process keyed lock and a cross-process durable `ControlLease`
   * on the `"lifecycle"` target (`rsi:publish:<scopeKey>`).
   * The caller commits its state and releases the lease inside one SQLite transaction,
   * while `finally` hands back the lease on any pre-commit error or cancellation.
   */
  async function withPublishOwnership<R>(
    scopeKey: string,
    fn: (fence: ControlLeaseFence) => Promise<R>,
  ): Promise<R> {
    return withKeyedLock(repoLocks, scopeKey, async () => {
      const targetID = `rsi:publish:${scopeKey}`
      const ownerOccurrenceID = currentRuntimeProcessOccurrence().occurrenceID
      const acquisition = acquireControlLease({
        target: "lifecycle",
        targetID,
        ownerOccurrenceID,
        leaseMilliseconds: PUBLISH_LEASE_MS,
        now: Date.now(),
      })
      if (!acquisition.acquired) {
        throw new GenomeConflictError({
          scopeKey,
          expectedCommit: "uncontested",
          actualCommit: "locked",
          message: `Genome scope ${scopeKey} is currently locked by active publication lease ${acquisition.lease.id} (owner ${acquisition.lease.owner_occurrence_id})`,
        })
      }
      const fence: ControlLeaseFence = {
        target: "lifecycle",
        targetID,
        leaseID: acquisition.lease.id,
        ownerOccurrenceID,
        now: Date.now(),
      }
      let releasedInTransaction = false
      const trackedFence: ControlLeaseFence = {
        ...fence,
        get now() {
          return Date.now()
        },
      }
      try {
        const result = await fn(trackedFence)
        releasedInTransaction = true
        return result
      } finally {
        if (!releasedInTransaction) {
          try {
            releaseControlLease({ ...fence, now: Date.now() })
          } catch {}
        }
      }
    })
  }

  function releasePublicationFenceInTransaction(db: Database.TxOrDb, fence: ControlLeaseFence): void {
    const checked = { ...fence, now: Date.now() }
    assertControlLeaseInTransaction(db, checked)
    releaseControlLeaseInTransaction(db, checked)
  }

  function verifyGitCommitReadable(scopeKey: string, repoDir: string, commitSha: string): void {
    if (!COMMIT_SHA_REGEX.test(commitSha)) return
    if (!fsSync.existsSync(path.join(repoDir, ".git"))) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Genome Git directory missing at ${repoDir} while SQLite pointer references ${commitSha}`,
      })
    }
    try {
      const resolved = runGitPlumbingSync(repoDir, ["rev-parse", "--verify", `${commitSha}^{commit}`])
      if (resolved !== commitSha) {
        throw new Error(`rev-parse returned ${resolved}`)
      }
    } catch (error) {
      throw new GenomeRepositoryCorruptError({
        scopeKey,
        repoPath: repoDir,
        message: `Genome commit ${commitSha} is corrupt or missing in ${repoDir}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  export async function ensureInitialized(input: {
    scope: RsiScope
    projectID?: string | null
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const dir = repoPath(input.scope, projectID)

    // Fast path: existing durable pointer (including explicit `"factory"` state!)
    const fastRow = Database.use((db) =>
      db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
    )
    if (fastRow) {
      if (fastRow.active_commit !== "factory") {
        verifyGitCommitReadable(scopeKey, fastRow.repo_path, fastRow.active_commit)
      }
      return toPointerSummary(fastRow)
    }

    return withPublishOwnership(scopeKey, async (fence) => {
      const existingRow = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )
      if (existingRow) {
        if (existingRow.active_commit !== "factory") {
          verifyGitCommitReadable(scopeKey, existingRow.repo_path, existingRow.active_commit)
        }
        Database.immediateTransaction((db) => {
          releasePublicationFenceInTransaction(db, fence)
        })
        return toPointerSummary(existingRow)
      }

      await fs.mkdir(dir, { recursive: true })
      if (!fsSync.existsSync(path.join(dir, ".git"))) {
        await gitMustSucceed(dir, ["init", "-q"], "fast")
      }

      const now = Date.now()
      const seedManifest: GenomeManifest = {
        schema_version: 1,
        scope: input.scope,
        tier: 1,
        origin: "seed",
        title: input.scope === "global" ? "Initialize Global Harness Genome" : "Initialize Project Harness Genome",
        hypothesis: "Establish clean Git-backed overlay baseline inheriting compiled factory invariants.",
        parent_commits: [],
        changed_assets: [],
        created_at: now,
      }
      const seedTree = new Map<string, string>([
        ["genome.json", `${JSON.stringify(seedManifest, null, 2)}\n`],
        // Only seed meta/policy.json in Global Genome so Project Genomes inherit global policy updates cleanly (P0-10).
        ...(input.scope === "global"
          ? ([["meta/policy.json", `${JSON.stringify(DEFAULT_META_POLICY, null, 2)}\n`]] as Array<[string, string]>)
          : []),
      ])
      const headSha = createGitCommitPlumbing({
        repoDir: dir,
        tree: seedTree,
        parentCommits: [],
        message: seedManifest.title,
      })

      GenomeTreeCache.cacheTree(scopeKey, headSha, seedTree)
      const bytes = totalTreeBytes(seedTree)

      Database.immediateTransaction((db) => {
        releasePublicationFenceInTransaction(db, fence)
        const current = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
        if (current) return

        db.insert(RsiGenomePointerTable)
          .values({
            scope_key: scopeKey,
            scope: input.scope,
            project_id: projectID,
            repo_path: dir,
            active_commit: headSha,
            last_known_good_commit: headSha,
            staged_commit: null,
            pareto_commits: [],
            consecutive_boot_failures: 0,
            active_commit_verified_runs: 1, // Seed aligns identically with factory baseline
            auto_evolve_enabled: 1,
            daily_budget_usd: 2.0,
            spent_today_usd: 0,
            reserved_budget_usd: 0,
            spent_day_utc: new Date(now).toISOString().slice(0, 10),
            cycle_counter: 0,
            time_created: now,
            time_updated: now,
          })
          .run()

        db.insert(RsiGenomeGenerationTable)
          .values({
            scope_key: scopeKey,
            commit_sha: headSha,
            scope: input.scope,
            project_id: projectID,
            parent_commits: [],
            tier: 1,
            origin: "seed",
            title: seedManifest.title,
            hypothesis: seedManifest.hypothesis,
            version_notes: seedManifest.hypothesis,
            changed_assets: [],
            status: "active",
            evaluation_status: "unevaluated",
            pass_rate: null,
            holdout_pass_rate: null,
            token_delta_pct: 0,
            genome_bytes: bytes,
            smoke_boot_ok: 1,
            critic_verdict: "skipped",
            critic_notes: "Initial factory-aligned seed commit",
            time_created: now,
            time_updated: now,
          })
          .onConflictDoNothing()
          .run()
      })

      const row = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!
      return toPointerSummary(row)
    })
  }

  export function readTreeSync(input: {
    scope: RsiScope
    commitSha: string
    projectID?: string | null
  }): ReadonlyMap<string, string> {
    return GenomeTreeCache.readTreeSync(input)
  }

  export async function readTree(input: {
    scope: RsiScope
    commitSha: string
    projectID?: string | null
  }): Promise<ReadonlyMap<string, string>> {
    return GenomeTreeCache.readTreeSync(input)
  }

  export function getPointerSync(scope: RsiScope, projectID?: string | null): RsiPointerSummary | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    if (!fsSync.existsSync(Database.Path())) {
      return undefined
    }
    const scopeKey = rsiScopeKey(scope, normalizedProjectID)
    const row = Database.use((db) =>
      db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
    )
    return row ? GenomeTreeCache.cachePointer(toPointerSummary(row)) : undefined
  }

  export function toPointerSummary(row: typeof RsiGenomePointerTable.$inferSelect): RsiPointerSummary {
    const todayUtc = new Date().toISOString().slice(0, 10)
    const spentToday = row.spent_day_utc === todayUtc ? row.spent_today_usd : 0
    return GenomeTreeCache.cachePointer(
      RsiPointerSummarySchema.parse({
        scopeKey: row.scope_key,
        scope: row.scope,
        projectID: row.project_id,
        repoPath: row.repo_path,
        factoryMode: isFactoryMode(),
        activeCommit: isFactoryMode() ? "factory" : row.active_commit,
        lastKnownGoodCommit: row.last_known_good_commit,
        stagedCommit: row.staged_commit,
        paretoCommits: row.pareto_commits,
        consecutiveBootFailures: row.consecutive_boot_failures,
        activeCommitVerifiedRuns: row.active_commit_verified_runs,
        autoEvolveEnabled: row.auto_evolve_enabled !== 0,
        dailyBudgetUsd: row.daily_budget_usd,
        spentTodayUsd: Number(spentToday.toFixed(4)),
        reservedBudgetUsd: Number(Math.max(0, row.reserved_budget_usd).toFixed(4)),
        cycleCounter: row.cycle_counter,
        timeUpdated: row.time_updated,
      }),
    )
  }

  /**
   * Recompute the multi-objective Pareto frontier strictly over eligible evaluated generations
   * (non-rejected, non-rolled-back, Smoke-Boot-verified, with real measured pass_rate).
   */
  function computeParetoCommitList(db: Database.TxOrDb, scopeKey: string): string[] {
    const candidates = db
      .select()
      .from(RsiGenomeGenerationTable)
      .where(eq(RsiGenomeGenerationTable.scope_key, scopeKey))
      .orderBy(desc(RsiGenomeGenerationTable.time_created))
      .limit(128)
      .all()
      .filter(
        (row) =>
          row.smoke_boot_ok === 1 &&
          row.evaluation_status === "evaluated" &&
          row.pass_rate !== null &&
          // Only actually approved/activated generations may enter Pareto parent sampling;
          // unapproved staged_l2, experimental, rejected, and rolled_back commits are strictly excluded (P0-01).
          (row.status === "active" || row.status === "pareto") &&
          row.critic_verdict !== "rejected" &&
          row.critic_verdict !== "inconclusive",
      )

    const frontier: string[] = []
    for (const item of candidates) {
      const itemHoldout = item.holdout_pass_rate ?? item.pass_rate!
      const itemPass = item.pass_rate!
      const itemBytes = item.genome_bytes
      const itemTok = item.token_delta_pct ?? 0

      const dominated = candidates.some((other) => {
        if (other.commit_sha === item.commit_sha) return false
        const otherHoldout = other.holdout_pass_rate ?? other.pass_rate!
        const otherPass = other.pass_rate!
        const otherBytes = other.genome_bytes
        const otherTok = other.token_delta_pct ?? 0

        const atLeastAsGood =
          otherHoldout >= itemHoldout &&
          otherPass >= itemPass &&
          otherBytes <= itemBytes &&
          otherTok <= itemTok
        const strictlyBetter =
          otherHoldout > itemHoldout ||
          otherPass > itemPass ||
          otherBytes < itemBytes ||
          otherTok < itemTok
        return atLeastAsGood && strictlyBetter
      })
      if (!dominated) frontier.push(item.commit_sha)
    }
    return frontier.slice(0, 8)
  }

  function incrementRevertedSkillsForCommitInTransaction(
    db: Database.TxOrDb,
    scopeKey: string,
    commitSha: string,
    now: number,
  ): void {
    const gen = db
      .select({ changedAssets: RsiGenomeGenerationTable.changed_assets })
      .from(RsiGenomeGenerationTable)
      .where(
        and(
          eq(RsiGenomeGenerationTable.scope_key, scopeKey),
          eq(RsiGenomeGenerationTable.commit_sha, commitSha),
        ),
      )
      .get()
    if (!gen) return
    const skillNames = new Set<string>()
    for (const asset of gen.changedAssets) {
      if (asset.kind === "skill" && asset.key.startsWith("skills/")) {
        const name = asset.key.split("/")[1]
        if (name) skillNames.add(name)
      }
    }
    if (skillNames.size === 0) return
    db.update(RsiSkillTelemetryTable)
      .set({
        reverted_count: sql`${RsiSkillTelemetryTable.reverted_count} + 1`,
        time_updated: now,
      })
      .where(
        and(
          eq(RsiSkillTelemetryTable.scope_key, scopeKey),
          inArray(RsiSkillTelemetryTable.skill_name, [...skillNames]),
        ),
      )
      .run()
  }

  export async function commitCandidate(input: {
    scope: RsiScope
    projectID?: string | null
    parentCommit?: string
    expectedActiveCommit?: string
    tier: RsiTier
    origin: RsiGenerationOrigin
    title: string
    hypothesis: string
    versionNotes?: string | null
    actor?: RsiAuditActor
    mutate: (draft: Map<string, string>) => void | Promise<void>
    allowManualBudgetBypass?: boolean
    evaluationStatus?: RsiEvaluationStatus
    passRate?: number | null
    holdoutPassRate?: number | null
    tokenDeltaPct?: number | null
    criticVerdict?: RsiCriticVerdict
    criticNotes?: string | null
    statusOverride?: RsiGenerationStatus
    autoActivate?: boolean
    stageForL2?: boolean
    suppressEvolvedEvent?: boolean
  }): Promise<{ commitSha: string; generation: RsiGenerationItem; pointer: RsiPointerSummary }> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const initialized = await ensureInitialized({ scope: input.scope, projectID })
    const dir = initialized.repoPath

    return withPublishOwnership(scopeKey, async (fence) => {
      const pointerRow = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!

      if (input.expectedActiveCommit && pointerRow.active_commit !== input.expectedActiveCommit) {
        throw new GenomeConflictError({
          scopeKey,
          expectedCommit: input.expectedActiveCommit,
          actualCommit: pointerRow.active_commit,
        })
      }

      const baseCommit =
        input.parentCommit && COMMIT_SHA_REGEX.test(input.parentCommit)
          ? input.parentCommit
          : pointerRow.active_commit

      const beforeTree = COMMIT_SHA_REGEX.test(baseCommit)
        ? GenomeTreeCache.readTreeSync({ scope: input.scope, commitSha: baseCommit, projectID })
        : new Map<string, string>()

      const draft = new Map(beforeTree)
      await input.mutate(draft)

      const now = Date.now()
      const preliminaryManifest: GenomeManifest = {
        schema_version: 1,
        scope: input.scope,
        tier: input.tier,
        origin: input.origin,
        title: input.title.trim().slice(0, 240),
        hypothesis: input.hypothesis.trim().slice(0, 4000),
        parent_commits: COMMIT_SHA_REGEX.test(baseCommit) ? [baseCommit] : [],
        changed_assets: [],
        created_at: now,
      }
      draft.set("genome.json", `${JSON.stringify(preliminaryManifest, null, 2)}\n`)

      const verified = verifyGenomeSmokeBoot({
        scopeKey,
        scope: input.scope,
        beforeTree,
        candidateTree: draft,
        manifest: preliminaryManifest,
        allowManualBudgetBypass: input.allowManualBudgetBypass,
      })
      if (verified.changedAssets.length === 0) {
        throw new Error("Genome candidate mutation produced zero asset changes")
      }

      // Compute effective deployment blast radius against the current active production commit
      // whenever parentCommit differs from active_commit so unapproved higher-tier diffs cannot bypass L2 (P0-01).
      let effectiveTier: RsiTier = Math.max(input.tier, verified.requiredTier) as RsiTier
      if (baseCommit !== pointerRow.active_commit && COMMIT_SHA_REGEX.test(pointerRow.active_commit)) {
        const deploymentBaseTree = GenomeTreeCache.readTreeSync({
          scope: input.scope,
          commitSha: pointerRow.active_commit,
          projectID,
        })
        const deploymentDiff = computeChangedAssets(deploymentBaseTree, draft)
        effectiveTier = Math.max(effectiveTier, deploymentDiff.maxRequiredTier) as RsiTier
      }

      const versionNotes = buildDefaultVersionNotes({
        title: preliminaryManifest.title,
        hypothesis: preliminaryManifest.hypothesis,
        changedAssets: verified.changedAssets,
        explicit: input.versionNotes,
      })
      const modules = extractModulesFromChangedAssets(verified.changedAssets)
      const finalManifest: GenomeManifest = {
        ...preliminaryManifest,
        tier: effectiveTier,
        version_notes: versionNotes,
        changed_assets: verified.changedAssets,
      }
      draft.set("genome.json", `${JSON.stringify(finalManifest, null, 2)}\n`)

      const commitSha = createGitCommitPlumbing({
        repoDir: dir,
        tree: draft,
        parentCommits: finalManifest.parent_commits,
        message: `[Tier ${effectiveTier} · ${input.origin}] ${finalManifest.title}`,
      })

      GenomeTreeCache.cacheTree(scopeKey, commitSha, draft)

      const bytes = totalTreeBytes(draft)
      const tokenDeltaPct =
        input.tokenDeltaPct !== undefined ? input.tokenDeltaPct : estimateTreeTokenDeltaPct(beforeTree, draft)
      const criticVerdict: RsiCriticVerdict = input.criticVerdict ?? (input.origin === "manual" ? "approved" : "skipped")
      const evaluationStatus: RsiEvaluationStatus =
        input.evaluationStatus ?? (input.passRate !== undefined && input.passRate !== null ? "evaluated" : "unevaluated")

      const isRejected =
        input.statusOverride === "rejected" || criticVerdict === "rejected" || criticVerdict === "inconclusive"
      const requiresL2 =
        !isRejected &&
        (input.stageForL2 === true || (input.autoActivate === true && effectiveTier >= 3 && input.origin !== "manual"))
      const shouldActivate = !isRejected && input.autoActivate === true && !requiresL2

      const status: RsiGenerationStatus =
        input.statusOverride ??
        (isRejected ? "rejected" : shouldActivate ? "active" : requiresL2 ? "staged_l2" : "experimental")

      let previousActiveCommit = pointerRow.active_commit
      let recordedAudit: RsiAuditLogItem | null = null

      Database.immediateTransaction((db) => {
        releasePublicationFenceInTransaction(db, fence)

        const freshPtr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
        previousActiveCommit = freshPtr.active_commit
        if (input.expectedActiveCommit && freshPtr.active_commit !== input.expectedActiveCommit) {
          throw new GenomeConflictError({
            scopeKey,
            expectedCommit: input.expectedActiveCommit,
            actualCommit: freshPtr.active_commit,
          })
        }

        if (shouldActivate) {
          db.update(RsiGenomeGenerationTable)
            .set({ status: "pareto", time_updated: now })
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.status, "active"),
              ),
            )
            .run()
        }

        db.insert(RsiGenomeGenerationTable)
          .values({
            scope_key: scopeKey,
            commit_sha: commitSha,
            scope: input.scope,
            project_id: projectID,
            parent_commits: finalManifest.parent_commits,
            tier: effectiveTier,
            origin: input.origin,
            title: finalManifest.title,
            hypothesis: finalManifest.hypothesis,
            version_notes: versionNotes,
            changed_assets: verified.changedAssets,
            status,
            evaluation_status: evaluationStatus,
            pass_rate: input.passRate ?? null,
            holdout_pass_rate: input.holdoutPassRate ?? null,
            token_delta_pct: tokenDeltaPct,
            genome_bytes: bytes,
            smoke_boot_ok: 1,
            critic_verdict: criticVerdict,
            critic_notes: input.criticNotes ?? null,
            time_created: now,
            time_updated: now,
          })
          .onConflictDoUpdate({
            target: [RsiGenomeGenerationTable.scope_key, RsiGenomeGenerationTable.commit_sha],
            set: {
              version_notes: versionNotes,
              status,
              evaluation_status: evaluationStatus,
              pass_rate: input.passRate ?? null,
              holdout_pass_rate: input.holdoutPassRate ?? null,
              token_delta_pct: tokenDeltaPct,
              critic_verdict: criticVerdict,
              critic_notes: input.criticNotes ?? null,
              time_updated: now,
            },
          })
          .run()

        const nextPareto = computeParetoCommitList(db, scopeKey)
        if (shouldActivate) {
          // Only advance last_known_good_commit if prior active commit recorded verified healthy execution.
          const canAdvanceLkg =
            freshPtr.consecutive_boot_failures === 0 &&
            freshPtr.active_commit_verified_runs > 0 &&
            (COMMIT_SHA_REGEX.test(freshPtr.active_commit) || freshPtr.active_commit === "factory")
          db.update(RsiGenomePointerTable)
            .set({
              active_commit: commitSha,
              last_known_good_commit: canAdvanceLkg ? freshPtr.active_commit : freshPtr.last_known_good_commit,
              staged_commit: freshPtr.staged_commit === commitSha ? null : freshPtr.staged_commit,
              pareto_commits: nextPareto,
              consecutive_boot_failures: 0,
              active_commit_verified_runs: 0,
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        } else if (requiresL2) {
          db.update(RsiGenomePointerTable)
            .set({
              staged_commit: commitSha,
              pareto_commits: nextPareto,
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        } else {
          db.update(RsiGenomePointerTable)
            .set({
              pareto_commits: nextPareto,
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        }

        const actor: RsiAuditActor =
          input.actor ??
          (input.origin === "manual"
            ? "user"
            : input.origin === "fast_compile"
              ? "fast_loop"
              : input.origin === "slow_evolve" || input.origin === "ablation_prune"
                ? "daemon"
                : "system")
        const auditAction =
          input.origin === "fast_compile"
            ? "skill_crystallize"
            : input.origin === "ablation_prune"
              ? "ablation_prune"
              : input.origin === "slow_evolve"
                ? "evolution_cycle"
                : "generation_commit"
        recordedAudit = RsiAuditLog.recordInTransaction(db, {
          scope: input.scope,
          projectID,
          action: auditAction,
          actor,
          status: isRejected ? "rejected" : requiresL2 ? "staged" : "ok",
          commitSha,
          previousCommitSha: previousActiveCommit,
          modules,
          title: finalManifest.title,
          summary: versionNotes,
          details: {
            tier: effectiveTier,
            origin: input.origin,
            status,
            evaluationStatus,
            passRate: input.passRate ?? null,
            holdoutPassRate: input.holdoutPassRate ?? null,
            tokenDeltaPct,
            criticVerdict,
            criticNotes: input.criticNotes ?? null,
            changedAssets: verified.changedAssets,
          },
          now,
        })
      })

      if (recordedAudit) {
        RsiAuditLog.publishAfterCommit(recordedAudit)
      }

      if (shouldActivate || requiresL2) {
        emitPointerChanged(scopeKey, input.scope, projectID)
        if (!input.suppressEvolvedEvent && input.origin !== "seed") {
          const eventAction: RsiGenomeEvolvedEvent["action"] = requiresL2
            ? "staged_l2"
            : input.origin === "fast_compile"
              ? "crystallized"
              : input.origin === "ablation_prune"
                ? "pruned"
                : input.origin === "manual"
                  ? "manual_commit"
                  : "activated"
          emitRsiGenomeEvolved({
            eventID: `rsievt_${Identifier.ascending("part")}`,
            scopeKey,
            scope: input.scope,
            projectID,
            action: eventAction,
            tier: effectiveTier,
            origin: input.origin,
            commitSha,
            previousCommitSha: previousActiveCommit,
            title: finalManifest.title,
            versionNotes,
            modules,
            changedAssets: verified.changedAssets,
            passRate: input.passRate ?? null,
            holdoutPassRate: input.holdoutPassRate ?? null,
            tokenDeltaPct,
            canRollback: shouldActivate && previousActiveCommit !== commitSha,
            requiresApproval: requiresL2,
            timestamp: now,
          })
        }
      }

      const updatedPointer = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!
      const genRow = Database.use((db) =>
        db
          .select()
          .from(RsiGenomeGenerationTable)
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, commitSha),
            ),
          )
          .get(),
      )!

      return {
        commitSha,
        generation: toGenerationItem(genRow, updatedPointer),
        pointer: toPointerSummary(updatedPointer),
      }
    })
  }

  export async function promoteCommit(input: {
    scope: RsiScope
    projectID?: string | null
    commitSha: string
    expectedActiveCommit?: string
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })

    return withPublishOwnership(scopeKey, async (fence) => {
      const preCheck = Database.use((db) => ({
        ptr: db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
        gen: db
          .select()
          .from(RsiGenomeGenerationTable)
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, input.commitSha),
            ),
          )
          .get(),
      }))
      if (
        !preCheck.gen ||
        preCheck.gen.status !== "staged_l2" ||
        preCheck.gen.smoke_boot_ok !== 1 ||
        preCheck.gen.critic_verdict === "rejected" ||
        preCheck.gen.critic_verdict === "inconclusive"
      ) {
        throw new GenomeSmokeBootError({
          scopeKey,
          code: "generation_not_promotable",
          message: `Generation ${input.commitSha.slice(0, 8)} is not eligible for L2 promotion (status=${preCheck.gen?.status ?? "missing"}, critic=${preCheck.gen?.critic_verdict ?? "missing"})`,
        })
      }
      if (preCheck.ptr && preCheck.ptr.staged_commit !== input.commitSha) {
        throw new GenomeSmokeBootError({
          scopeKey,
          code: "generation_not_promotable",
          message: `Generation ${input.commitSha.slice(0, 8)} is not the current staged L2 commit (${preCheck.ptr.staged_commit?.slice(0, 8) ?? "none"})`,
        })
      }

      const tree = GenomeTreeCache.readTreeSync({ scope: input.scope, commitSha: input.commitSha, projectID })
      const manifestRaw = tree.get("genome.json")
      if (!manifestRaw) throw new Error(`Commit ${input.commitSha} contains no genome.json`)
      const manifest = GenomeManifestSchema.parse(JSON.parse(manifestRaw))
      const parentSha = manifest.parent_commits[0]
      const beforeTree =
        parentSha && COMMIT_SHA_REGEX.test(parentSha)
          ? GenomeTreeCache.readTreeSync({ scope: input.scope, commitSha: parentSha, projectID })
          : new Map<string, string>()

      verifyGenomeSmokeBoot({
        scopeKey,
        scope: input.scope,
        beforeTree,
        candidateTree: tree,
        manifest,
        allowManualBudgetBypass: true,
      })

      const now = Date.now()
      const modules = extractModulesFromChangedAssets(manifest.changed_assets)
      const versionNotes = buildDefaultVersionNotes({
        title: manifest.title,
        hypothesis: manifest.hypothesis,
        changedAssets: manifest.changed_assets,
        explicit: manifest.version_notes,
      })
      let previousCommitSha = "factory"
      let promotedGenRow: typeof RsiGenomeGenerationTable.$inferSelect | undefined
      let recordedAudit: RsiAuditLogItem | null = null

      Database.immediateTransaction((db) => {
        releasePublicationFenceInTransaction(db, fence)
        const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
        previousCommitSha = ptr.active_commit
        if (input.expectedActiveCommit && ptr.active_commit !== input.expectedActiveCommit) {
          throw new GenomeConflictError({
            scopeKey,
            expectedCommit: input.expectedActiveCommit,
            actualCommit: ptr.active_commit,
          })
        }
        const txGen = db
          .select()
          .from(RsiGenomeGenerationTable)
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, input.commitSha),
            ),
          )
          .get()
        if (
          !txGen ||
          txGen.status !== "staged_l2" ||
          txGen.smoke_boot_ok !== 1 ||
          txGen.critic_verdict === "rejected" ||
          txGen.critic_verdict === "inconclusive" ||
          ptr.staged_commit !== input.commitSha
        ) {
          throw new GenomeSmokeBootError({
            scopeKey,
            code: "generation_not_promotable",
            message: `Generation ${input.commitSha.slice(0, 8)} is not eligible for L2 promotion`,
          })
        }
        db.update(RsiGenomeGenerationTable)
          .set({ status: "pareto", time_updated: now })
          .where(and(eq(RsiGenomeGenerationTable.scope_key, scopeKey), eq(RsiGenomeGenerationTable.status, "active")))
          .run()
        db.update(RsiGenomeGenerationTable)
          .set({ status: "active", time_updated: now })
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, input.commitSha),
            ),
          )
          .run()
        promotedGenRow = db
          .select()
          .from(RsiGenomeGenerationTable)
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, input.commitSha),
            ),
          )
          .get()
        const pareto = computeParetoCommitList(db, scopeKey)
        const canAdvanceLkg =
          ptr.consecutive_boot_failures === 0 &&
          ptr.active_commit_verified_runs > 0 &&
          (COMMIT_SHA_REGEX.test(ptr.active_commit) || ptr.active_commit === "factory")
        db.update(RsiGenomePointerTable)
          .set({
            active_commit: input.commitSha,
            last_known_good_commit: canAdvanceLkg ? ptr.active_commit : ptr.last_known_good_commit,
            staged_commit: ptr.staged_commit === input.commitSha ? null : ptr.staged_commit,
            pareto_commits: pareto,
            consecutive_boot_failures: 0,
            active_commit_verified_runs: 0,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()

        recordedAudit = RsiAuditLog.recordInTransaction(db, {
          scope: input.scope,
          projectID,
          action: "generation_promote",
          actor: "user",
          status: "ok",
          commitSha: input.commitSha,
          previousCommitSha,
          modules,
          title: `Promoted ${manifest.title}`,
          summary: versionNotes,
          details: {
            tier: manifest.tier,
            origin: manifest.origin,
            changedAssets: manifest.changed_assets,
          },
          now,
        })
      })

      if (recordedAudit) {
        RsiAuditLog.publishAfterCommit(recordedAudit)
      }
      emitPointerChanged(scopeKey, input.scope, projectID)
      emitRsiGenomeEvolved({
        eventID: `rsievt_${Identifier.ascending("part")}`,
        scopeKey,
        scope: input.scope,
        projectID,
        action: "promoted",
        tier: manifest.tier,
        origin: manifest.origin,
        commitSha: input.commitSha,
        previousCommitSha,
        title: manifest.title,
        versionNotes,
        modules,
        changedAssets: manifest.changed_assets,
        passRate: promotedGenRow?.pass_rate ?? null,
        holdoutPassRate: promotedGenRow?.holdout_pass_rate ?? null,
        tokenDeltaPct: promotedGenRow?.token_delta_pct ?? null,
        canRollback: previousCommitSha !== input.commitSha,
        requiresApproval: false,
        timestamp: now,
      })
      return getPointerSync(input.scope, projectID)!
    })
  }

  export async function rollback(input: {
    scope: RsiScope
    projectID?: string | null
    target: string
    expectedActiveCommit?: string
    reason?: string
    actor?: RsiAuditActor
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    // Emergency `"factory"` escape hatch must remain reachable even when active_commit is corrupt in Git!
    const existingRow = Database.use((db) =>
      db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
    )
    if (!existingRow || input.target !== "factory") {
      await ensureInitialized({ scope: input.scope, projectID })
    }

    return withPublishOwnership(scopeKey, async (fence) => {
      const ptr = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!
      if (input.expectedActiveCommit && ptr.active_commit !== input.expectedActiveCommit) {
        throw new GenomeConflictError({
          scopeKey,
          expectedCommit: input.expectedActiveCommit,
          actualCommit: ptr.active_commit,
        })
      }

      const targetCommit =
        input.target === "last_known_good"
          ? ptr.last_known_good_commit
          : input.target === "factory"
            ? "factory"
            : input.target.trim()

      if (targetCommit !== "factory") {
        if (!COMMIT_SHA_REGEX.test(targetCommit)) {
          throw new Error(`Invalid rollback target ${JSON.stringify(input.target)}`)
        }
        const candidateGen = Database.use((db) =>
          db
            .select()
            .from(RsiGenomeGenerationTable)
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, targetCommit),
              ),
            )
            .get(),
        )
        const eligibleHistoricalStatus =
          candidateGen &&
          (candidateGen.status === "active" || candidateGen.status === "pareto" || candidateGen.status === "rolled_back")
        if (
          !candidateGen ||
          !eligibleHistoricalStatus ||
          candidateGen.smoke_boot_ok !== 1 ||
          candidateGen.critic_verdict === "rejected" ||
          candidateGen.critic_verdict === "inconclusive"
        ) {
          throw new GenomeSmokeBootError({
            scopeKey,
            code: "generation_never_activated",
            message: `Cannot roll back to commit ${targetCommit.slice(0, 8)}: generation was rejected, unapproved, or never activated (status=${candidateGen?.status ?? "missing"}, critic=${candidateGen?.critic_verdict ?? "missing"})`,
          })
        }
        GenomeTreeCache.readTreeSync({ scope: input.scope, commitSha: targetCommit, projectID })
      }

      const now = Date.now()
      let previousCommitSha = ptr.active_commit
      let targetGenRow: typeof RsiGenomeGenerationTable.$inferSelect | undefined
      let recordedAudit: RsiAuditLogItem | null = null

      Database.immediateTransaction((db) => {
        releasePublicationFenceInTransaction(db, fence)
        const freshPtr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
        previousCommitSha = freshPtr.active_commit
        if (input.expectedActiveCommit && freshPtr.active_commit !== input.expectedActiveCommit) {
          throw new GenomeConflictError({
            scopeKey,
            expectedCommit: input.expectedActiveCommit,
            actualCommit: freshPtr.active_commit,
          })
        }
        if (COMMIT_SHA_REGEX.test(freshPtr.active_commit) && freshPtr.active_commit !== targetCommit) {
          db.update(RsiGenomeGenerationTable)
            .set({ status: "rolled_back", time_updated: now })
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, freshPtr.active_commit),
              ),
            )
            .run()
          incrementRevertedSkillsForCommitInTransaction(db, scopeKey, freshPtr.active_commit, now)
        }
        if (COMMIT_SHA_REGEX.test(targetCommit)) {
          db.update(RsiGenomeGenerationTable)
            .set({ status: "active", time_updated: now })
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, targetCommit),
              ),
            )
            .run()
          targetGenRow = db
            .select()
            .from(RsiGenomeGenerationTable)
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, targetCommit),
              ),
            )
            .get()
        }
        const pareto = computeParetoCommitList(db, scopeKey)
        db.update(RsiGenomePointerTable)
          .set({
            active_commit: targetCommit,
            pareto_commits: pareto,
            consecutive_boot_failures: 0,
            active_commit_verified_runs: targetCommit === freshPtr.last_known_good_commit ? 1 : 0,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()

        const rollbackSummary =
          input.reason?.trim() ||
          `Rolled back active Genome from ${previousCommitSha.slice(0, 8)} to ${targetCommit === "factory" ? "factory" : targetCommit.slice(0, 8)}`
        recordedAudit = RsiAuditLog.recordInTransaction(db, {
          scope: input.scope,
          projectID,
          action: "generation_rollback",
          actor: input.actor ?? "user",
          status: "ok",
          commitSha: targetCommit,
          previousCommitSha,
          modules: targetGenRow ? extractModulesFromChangedAssets(targetGenRow.changed_assets) : [],
          title:
            targetCommit === "factory"
              ? "Rolled back to Factory Baseline"
              : `Rolled back to ${targetGenRow?.title ?? targetCommit.slice(0, 8)}`,
          summary: rollbackSummary,
          details: {
            requestedTarget: input.target,
            resolvedTarget: targetCommit,
            previousCommitSha,
            reason: input.reason ?? null,
          },
          now,
        })
      })

      if (recordedAudit) {
        RsiAuditLog.publishAfterCommit(recordedAudit)
      }
      emitPointerChanged(scopeKey, input.scope, projectID)
      emitRsiGenomeEvolved({
        eventID: `rsievt_${Identifier.ascending("part")}`,
        scopeKey,
        scope: input.scope,
        projectID,
        action: "rolled_back",
        tier: (targetGenRow?.tier as RsiTier | undefined) ?? 1,
        origin: "rollback",
        commitSha: targetCommit,
        previousCommitSha,
        title:
          targetCommit === "factory"
            ? "Rolled back to Factory Baseline"
            : `Rolled back to ${targetGenRow?.title ?? targetCommit.slice(0, 8)}`,
        versionNotes:
          input.reason?.trim() ||
          targetGenRow?.version_notes ||
          `Switched active Genome pointer back to ${targetCommit === "factory" ? "factory baseline" : targetCommit.slice(0, 8)}.`,
        modules: targetGenRow ? extractModulesFromChangedAssets(targetGenRow.changed_assets) : [],
        changedAssets: targetGenRow?.changed_assets ?? [],
        passRate: targetGenRow?.pass_rate ?? null,
        holdoutPassRate: targetGenRow?.holdout_pass_rate ?? null,
        tokenDeltaPct: targetGenRow?.token_delta_pct ?? null,
        canRollback: false,
        requiresApproval: false,
        timestamp: now,
      })
      return getPointerSync(input.scope, projectID)!
    })
  }

  /**
   * Commit-bound circuit-breaker health monitor:
   * - Ignores stale reports from older pinned commits (`commitSha !== active_commit`).
   * - Healthy executions increment `active_commit_verified_runs` and promote `last_known_good_commit`.
   * - Consecutive failures on the active commit trigger atomic rollback + skill reversion telemetry + Pareto recomputation.
   */
  export function recordRuntimeHealthOutcome(input: {
    scope: RsiScope
    projectID?: string | null
    commitSha: string
    occurrenceID?: string
    healthy: boolean
    reason?: string
  }): { rolledBack: boolean; ignoredStaleCommit: boolean; activeCommit: string } {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    let rolledBack = false
    let ignoredStaleCommit = false
    let activeCommit = "factory"
    let rolledBackFromCommit = "factory"
    let circuitAudit: RsiAuditLogItem | null = null
    let circuitSummary = ""
    let circuitModules: RsiAssetKind[] = []
    const now = Date.now()

    Database.immediateTransaction((db) => {
      const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
      if (!ptr) return
      activeCommit = ptr.active_commit
      if (ptr.active_commit !== input.commitSha) {
        ignoredStaleCommit = true
        return
      }
      if (input.occurrenceID) {
        const occKey = `${scopeKey}:${ptr.active_commit}:${input.occurrenceID}`
        if (recordedHealthOccurrences.has(occKey)) {
          return
        }
        if (recordedHealthOccurrences.size >= MAX_RECORDED_HEALTH_OCCURRENCES) {
          const oldest = recordedHealthOccurrences.values().next().value
          if (oldest) recordedHealthOccurrences.delete(oldest)
        }
        recordedHealthOccurrences.add(occKey)
      }
      if (input.healthy) {
        // Keep last_known_good_commit pointing to the prior verified recovery commit so subsequent
        // consecutive failures after an initial healthy run can still circuit-break safely (P0-06).
        // last_known_good_commit advances when the NEXT commit activates with active_commit_verified_runs > 0.
        db.update(RsiGenomePointerTable)
          .set({
            consecutive_boot_failures: 0,
            active_commit_verified_runs: ptr.active_commit_verified_runs + 1,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()
        return
      }

      const nextFailures = ptr.consecutive_boot_failures + 1
      let maxFailures = DEFAULT_META_POLICY.circuit_breaker_max_failures
      if (COMMIT_SHA_REGEX.test(ptr.active_commit)) {
        try {
          const tree = GenomeTreeCache.readTreeSync({ scope: input.scope, commitSha: ptr.active_commit, projectID })
          let rawPolicy = tree.get("meta/policy.json")
          if (!rawPolicy && input.scope === "project") {
            const globalActive = GenomeTreeCache.getPointerSync("global")?.activeCommit
            if (globalActive && COMMIT_SHA_REGEX.test(globalActive)) {
              rawPolicy = GenomeTreeCache.readTreeSync({ scope: "global", commitSha: globalActive }).get("meta/policy.json")
            }
          }
          if (rawPolicy) {
            maxFailures = GenomeMetaPolicySchema.parse(JSON.parse(rawPolicy)).circuit_breaker_max_failures
          }
        } catch {}
      }

      if (nextFailures >= maxFailures && ptr.active_commit !== ptr.last_known_good_commit) {
        rolledBack = true
        rolledBackFromCommit = ptr.active_commit
        let recoveryCommit = ptr.last_known_good_commit
        if (COMMIT_SHA_REGEX.test(recoveryCommit)) {
          try {
            verifyGitCommitReadable(scopeKey, ptr.repo_path, recoveryCommit)
          } catch {
            recoveryCommit = "factory"
          }
        }
        activeCommit = recoveryCommit
        const reasonNote = input.reason ? ` (${input.reason.slice(0, 240)})` : ""
        circuitSummary = `Circuit-breaker auto-rollback after ${nextFailures} runtime failures${reasonNote}`
        const failedGen = db
          .select()
          .from(RsiGenomeGenerationTable)
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, ptr.active_commit),
            ),
          )
          .get()
        circuitModules = failedGen ? extractModulesFromChangedAssets(failedGen.changed_assets) : []
        // Preserve original immutable critic_notes; record circuit-breaker cause in rsi_audit_log (P0-06).
        db.update(RsiGenomeGenerationTable)
          .set({
            status: "rolled_back",
            time_updated: now,
          })
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, ptr.active_commit),
            ),
          )
          .run()
        incrementRevertedSkillsForCommitInTransaction(db, scopeKey, ptr.active_commit, now)

        if (COMMIT_SHA_REGEX.test(recoveryCommit)) {
          db.update(RsiGenomeGenerationTable)
            .set({ status: "active", time_updated: now })
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, recoveryCommit),
              ),
            )
            .run()
        }
        const pareto = computeParetoCommitList(db, scopeKey)
        db.update(RsiGenomePointerTable)
          .set({
            active_commit: recoveryCommit,
            pareto_commits: pareto,
            consecutive_boot_failures: 0,
            active_commit_verified_runs: 1,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()

        circuitAudit = RsiAuditLog.recordInTransaction(db, {
          scope: input.scope,
          projectID,
          action: "circuit_breaker_rollback",
          actor: "circuit_breaker",
          status: "ok",
          commitSha: activeCommit,
          previousCommitSha: rolledBackFromCommit,
          modules: circuitModules,
          title: `Circuit-breaker auto-rollback (${rolledBackFromCommit.slice(0, 8)} -> ${activeCommit.slice(0, 8)})`,
          summary: circuitSummary,
          details: {
            consecutiveFailures: nextFailures,
            maxFailures,
            occurrenceID: input.occurrenceID ?? null,
            reason: input.reason ?? null,
          },
          now,
        })
      } else {
        db.update(RsiGenomePointerTable)
          .set({
            consecutive_boot_failures: nextFailures,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()
      }
    })

    if (circuitAudit) {
      RsiAuditLog.publishAfterCommit(circuitAudit)
    }
    if (rolledBack) {
      emitPointerChanged(scopeKey, input.scope, projectID)
      emitRsiGenomeEvolved({
        eventID: `rsievt_${Identifier.ascending("part")}`,
        scopeKey,
        scope: input.scope,
        projectID,
        action: "circuit_breaker_rollback",
        tier: 1,
        origin: "rollback",
        commitSha: activeCommit,
        previousCommitSha: rolledBackFromCommit,
        title: `Circuit-breaker auto-rollback to ${activeCommit === "factory" ? "Factory" : activeCommit.slice(0, 8)}`,
        versionNotes: circuitSummary,
        modules: circuitModules,
        changedAssets: [],
        passRate: null,
        holdoutPassRate: null,
        tokenDeltaPct: null,
        canRollback: false,
        requiresApproval: false,
        timestamp: now,
      })
    }
    return { rolledBack, ignoredStaleCommit, activeCommit }
  }

  /**
   * Production hook called at real session turn settlement/fault boundaries.
   */
  export function recordSessionTurnHealth(input: {
    pin: SessionGenomePin
    occurrenceID: string
    healthy: boolean
    reason?: string
  }): void {
    try {
      if (COMMIT_SHA_REGEX.test(input.pin.globalCommit)) {
        recordRuntimeHealthOutcome({
          scope: "global",
          commitSha: input.pin.globalCommit,
          occurrenceID: input.occurrenceID,
          healthy: input.healthy,
          reason: input.reason,
        })
      }
      if (input.pin.projectID && COMMIT_SHA_REGEX.test(input.pin.projectCommit)) {
        recordRuntimeHealthOutcome({
          scope: "project",
          projectID: input.pin.projectID,
          commitSha: input.pin.projectCommit,
          occurrenceID: input.occurrenceID,
          healthy: input.healthy,
          reason: input.reason,
        })
      }
    } catch (error) {
      log.warn("failed recording session genome health outcome", {
        occurrenceID: input.occurrenceID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  export function toGenerationItem(
    row: typeof RsiGenomeGenerationTable.$inferSelect,
    pointer?: typeof RsiGenomePointerTable.$inferSelect,
  ): RsiGenerationItem {
    return RsiGenerationItemSchema.parse({
      scopeKey: row.scope_key,
      commitSha: row.commit_sha,
      scope: row.scope,
      projectID: row.project_id,
      parentCommits: row.parent_commits,
      tier: row.tier as RsiTier,
      origin: row.origin,
      title: row.title,
      hypothesis: row.hypothesis,
      versionNotes:
        row.version_notes && row.version_notes.trim()
          ? row.version_notes
          : buildDefaultVersionNotes({
              title: row.title,
              hypothesis: row.hypothesis,
              changedAssets: row.changed_assets,
            }),
      modules: extractModulesFromChangedAssets(row.changed_assets),
      changedAssets: row.changed_assets,
      status: row.status,
      evaluationStatus: row.evaluation_status,
      passRate: row.pass_rate,
      holdoutPassRate: row.holdout_pass_rate,
      tokenDeltaPct: row.token_delta_pct,
      genomeBytes: row.genome_bytes,
      smokeBootOk: row.smoke_boot_ok !== 0,
      criticVerdict: row.critic_verdict,
      criticNotes: row.critic_notes,
      isActive: pointer ? pointer.active_commit === row.commit_sha : row.status === "active",
      isLastKnownGood: pointer ? pointer.last_known_good_commit === row.commit_sha : false,
      isStaged: pointer ? pointer.staged_commit === row.commit_sha : row.status === "staged_l2",
      isPareto: pointer ? pointer.pareto_commits.includes(row.commit_sha) : false,
      timeCreated: row.time_created,
    })
  }

  export async function listGenerations(input: {
    scope: RsiScope
    projectID?: string | null
    limit?: number
  }): Promise<RsiGenerationItem[]> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const limit = Math.min(Math.max(input.limit ?? 30, 1), 100)
    return Database.use((db) => {
      const pointer = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
      const rows = db
        .select()
        .from(RsiGenomeGenerationTable)
        .where(eq(RsiGenomeGenerationTable.scope_key, scopeKey))
        .orderBy(desc(RsiGenomeGenerationTable.time_created))
        .limit(limit)
        .all()
      return rows.map((row) => toGenerationItem(row, pointer))
    })
  }

  export async function diffCommit(input: {
    scope: RsiScope
    projectID?: string | null
    commitSha: string
    baseCommitSha?: string
  }): Promise<{ baseCommitSha: string; diffText: string; generation: RsiGenerationItem | null }> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const ptr = await ensureInitialized({ scope: input.scope, projectID })
    const pointerRow = Database.use((db) =>
      db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
    )
    const genRow = Database.use((db) =>
      db
        .select()
        .from(RsiGenomeGenerationTable)
        .where(
          and(
            eq(RsiGenomeGenerationTable.scope_key, scopeKey),
            eq(RsiGenomeGenerationTable.commit_sha, input.commitSha),
          ),
        )
        .get(),
    )
    const base =
      input.baseCommitSha && COMMIT_SHA_REGEX.test(input.baseCommitSha)
        ? input.baseCommitSha
        : genRow?.parent_commits[0] && COMMIT_SHA_REGEX.test(genRow.parent_commits[0])
          ? genRow.parent_commits[0]
          : ""

    const diffArgs = base
      ? ["diff", "--no-color", base, input.commitSha]
      : ["show", "--no-color", "--format=medium", input.commitSha]
    const diffText = await gitMustSucceed(ptr.repoPath, diffArgs, "fast")
    return {
      baseCommitSha: base || "root",
      diffText,
      generation: genRow ? toGenerationItem(genRow, pointerRow) : null,
    }
  }

  /**
   * Concurrency-safe daily monetary budget admission using atomic SQLite reservation.
   * Caller MUST settle via `settleBudget` inside a `finally` block using canonical provider usage cost.
   */
  export async function reserveBudget(input: {
    scope: RsiScope
    projectID?: string | null
    estimatedUsd: number
  }): Promise<{ scopeKey: string; reservedUsd: number; pointer: RsiPointerSummary }> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const todayUtc = new Date().toISOString().slice(0, 10)
    const now = Date.now()
    const reserveAmount = Math.max(0, Number(input.estimatedUsd.toFixed(6)))

    const updated = Database.immediateTransaction((db) => {
      const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
      const priorSpend = ptr.spent_day_utc === todayUtc ? ptr.spent_today_usd : 0
      const priorReserved = ptr.spent_day_utc === todayUtc ? Math.max(0, ptr.reserved_budget_usd) : 0
      const committed = priorSpend + priorReserved
      if (ptr.daily_budget_usd > 0 && committed + reserveAmount > ptr.daily_budget_usd) {
        throw new GenomeBudgetExhaustedError({
          scopeKey,
          dailyBudgetUsd: ptr.daily_budget_usd,
          committedUsd: committed,
        })
      }
      db.update(RsiGenomePointerTable)
        .set({
          spent_day_utc: todayUtc,
          spent_today_usd: priorSpend,
          reserved_budget_usd: priorReserved + reserveAmount,
          time_updated: now,
        })
        .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
        .run()
      return db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
    })
    return { scopeKey, reservedUsd: reserveAmount, pointer: toPointerSummary(updated) }
  }

  /**
   * Reconciles a reserved budget slot against actual canonical `ProviderUsageEventTable` rows
   * (or an explicit measured fallback cost when no ledger rows were emitted for synthetic streams).
   */
  export function queryRecordedUsageUsd(sessionIDs: readonly string[]): number {
    if (sessionIDs.length === 0) return 0
    const row = Database.use((db) =>
      db
        .select({ total: sql<number>`coalesce(sum(${ProviderUsageEventTable.cost_usd}), 0)` })
        .from(ProviderUsageEventTable)
        .where(inArray(ProviderUsageEventTable.session_id, [...sessionIDs]))
        .get(),
    )
    return Math.max(0, Number(row?.total ?? 0))
  }

  export async function settleBudget(input: {
    scope: RsiScope
    projectID?: string | null
    reservedUsd: number
    actualUsd: number
    incrementCycle?: boolean
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const todayUtc = new Date().toISOString().slice(0, 10)
    const now = Date.now()
    const actual = Math.max(0, Number(input.actualUsd.toFixed(6)))
    const reserved = Math.max(0, Number(input.reservedUsd.toFixed(6)))

    const updated = Database.immediateTransaction((db) => {
      const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
      const priorSpend = ptr.spent_day_utc === todayUtc ? ptr.spent_today_usd : 0
      const priorReserved = ptr.spent_day_utc === todayUtc ? Math.max(0, ptr.reserved_budget_usd) : 0
      db.update(RsiGenomePointerTable)
        .set({
          spent_day_utc: todayUtc,
          spent_today_usd: Number((priorSpend + actual).toFixed(6)),
          reserved_budget_usd: Number(Math.max(0, priorReserved - reserved).toFixed(6)),
          cycle_counter: ptr.cycle_counter + (input.incrementCycle ? 1 : 0),
          time_updated: now,
        })
        .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
        .run()
      return db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
    })
    return toPointerSummary(updated)
  }

  export async function updateSettings(input: {
    scope: RsiScope
    projectID?: string | null
    autoEvolveEnabled?: boolean
    dailyBudgetUsd?: number
    actor?: RsiAuditActor
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const now = Date.now()
    let recordedAudit: RsiAuditLogItem | null = null

    Database.immediateTransaction((db) => {
      const before = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
      const nextAuto =
        input.autoEvolveEnabled !== undefined ? (input.autoEvolveEnabled ? 1 : 0) : before.auto_evolve_enabled
      const nextBudget =
        input.dailyBudgetUsd !== undefined ? Math.max(0, input.dailyBudgetUsd) : before.daily_budget_usd
      db.update(RsiGenomePointerTable)
        .set({
          auto_evolve_enabled: nextAuto,
          daily_budget_usd: nextBudget,
          time_updated: now,
        })
        .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
        .run()

      const changes: string[] = []
      if (nextAuto !== before.auto_evolve_enabled) {
        changes.push(`autoEvolveEnabled: ${before.auto_evolve_enabled !== 0} -> ${nextAuto !== 0}`)
      }
      if (nextBudget !== before.daily_budget_usd) {
        changes.push(`dailyBudgetUsd: $${before.daily_budget_usd.toFixed(2)} -> $${nextBudget.toFixed(2)}`)
      }
      if (changes.length > 0) {
        recordedAudit = RsiAuditLog.recordInTransaction(db, {
          scope: input.scope,
          projectID,
          action: "policy_update",
          actor: input.actor ?? "user",
          status: "ok",
          commitSha: before.active_commit,
          modules: ["meta"],
          title: `Updated ${input.scope} RSI policy settings`,
          summary: changes.join("; "),
          details: {
            before: {
              autoEvolveEnabled: before.auto_evolve_enabled !== 0,
              dailyBudgetUsd: before.daily_budget_usd,
            },
            after: {
              autoEvolveEnabled: nextAuto !== 0,
              dailyBudgetUsd: nextBudget,
            },
          },
          now,
        })
      }
    })
    if (recordedAudit) {
      RsiAuditLog.publishAfterCommit(recordedAudit)
    }
    return getPointerSync(input.scope, projectID)!
  }
}

GenomeTreeCache.registerPointerReader((scope, projectID) => GenomeRepository.getPointerSync(scope, projectID))
