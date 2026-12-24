import { deploymentHealth } from "@/application/execution"
import { execFileSync } from "node:child_process"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import Ajv from "ajv"
import { createTwoFilesPatch } from "diff"
import { transform as transformTypeScript } from "sucrase"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { RsiBudgetLedger } from "./budget-ledger"
import { deployment, resolveTriggerPolicy, type OperatorPolicy } from "./operator-policy"
import { completedEvolutionCycle } from "./learning-queue"
import { RsiOperationTable, RsiActivationTable } from "./rsi.sql"
import { changedHookRisk } from "@/hooks/matcher"
import { InvariantVerifier } from "./invariant-verifier"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { ProjectTable } from "@/project/project.sql"
import { Skill } from "@/skill/skill"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { GLOBAL_TOOL_ID_SET } from "@/tool/tool-id-catalog"
import { hostGit } from "@/util/git"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import { RsiGenomeGenerationTable, RsiGenomePointerTable, type RsiChangedAssetRecord } from "./rsi.sql"
import {
  extractExpertSquadPathParts,
  isHighRiskGenomeExpertSquadTree,
  validateGenomeExpertSquadBundle,
} from "./expert-squad-genome"
import { COMMIT_SHA_REGEX, GenomeTreeCache } from "./tree-cache"
import {
  GenomeManifestSchema,
  GenomeMicroToolSpecSchema,
  GenomeRepositoryCorruptError,
  RsiDomainError,
  RsiGenerationItemSchema,
  RsiPointerStateSchema,
  triggerLimits,
  classifyGenomeAssetPath,
  rsiScopeKey,
  type GenomeManifest,
  type GenomeMetaPolicy,
  type RsiAssetKind,
  type RsiGenerationItem,
  type RsiPointerState,
  type RsiScope,
  type RsiTier,
} from "./types"

function extractModulesFromChangedAssets(changed: readonly RsiChangedAssetRecord[]): RsiAssetKind[] {
  return [...new Set(changed.map((item) => item.kind))]
}

export function buildDefaultVersionNotes(input: {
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
    .map(
      ([kind, items]) =>
        `[${kind}] ${items.slice(0, 4).join(", ")}${items.length > 4 ? ` (+${items.length - 4})` : ""}`,
    )
    .join(" | ")
  const base = input.hypothesis.trim() || input.title.trim()
  return (moduleSummary ? `${base}\n${moduleSummary}` : base).slice(0, 4000)
}

const log = Log.create({ service: "rsi.genome-repo" })

const MAX_PROMPT_OVERRIDE_BYTES = 64 * 1024

const ajvValidator = new Ajv({ strict: false, allErrors: true, addUsedSchema: false })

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
      "invalid_expert_squad",
      "unsanitized_global_asset",
      "generation_not_promotable",
      "generation_never_activated",
    ]),
    message: z.string(),
  }),
)

const repoLocks = new Map<string, Promise<unknown>>()
const pointerChangeListeners = new Set<
  (event: { scopeKey: string; scope: RsiScope; projectID: string | null }) => void
>()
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
    const retained = db.get(sql`SELECT 1 FROM rsi_operation WHERE id=${entry.operationID} AND scope_key=${scopeKey} AND state IN ('queued','running','cancelling','reconciling','staged')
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

export function pruneOrphanReferences(db: Database.TxOrDb, scopeKey: string, repo: string) {
  const entries = listCandidateReferences(repo)
  if (!entries.length) return
  const orphan = findUnretainedCandidateReferences(db, scopeKey, entries)
  deleteCandidateReferences(repo, orphan)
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

export function totalTreeBytes(tree: ReadonlyMap<string, string>): number {
  let bytes = 0
  for (const [k, v] of tree.entries()) {
    if (k === "genome.json") continue
    bytes += Buffer.byteLength(v, "utf8")
  }
  return bytes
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

export function logicalAssetKey({ kind, key }: RsiChangedAssetRecord) {
  if (kind === "micro_tool") return key.replace(/\.(json|ts)$/, "")
  if (kind === "expert_squad" || kind === "skill") return key.split("/").slice(0, 2).join("/")
  return key
}

export function computeChangedAssets(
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
    let expertSquadHighRisk = false
    if (key.startsWith("micro-tools/")) {
      const base = key.replace(/\.(json|ts)$/, "")
      for (const specRaw of [beforeTree.get(`${base}.json`), afterTree.get(`${base}.json`)])
        if (specRaw) {
          try {
            const parsed = JSON.parse(specRaw) as { readonly?: boolean }
            if (parsed.readonly === false) microToolReadonly = false
          } catch {}
        }
    } else if (key === "hooks/hooks.json") {
      hookHasExecutableCommand = changedHookRisk(
        prev === undefined ? undefined : InvariantVerifier.parseHooks(prev),
        next === undefined ? undefined : InvariantVerifier.parseHooks(next),
      )
    } else if (key.startsWith("expert-squads/")) {
      const parts = extractExpertSquadPathParts(key)
      if (parts) {
        expertSquadHighRisk =
          isHighRiskGenomeExpertSquadTree(beforeTree, parts.squadID) ||
          isHighRiskGenomeExpertSquadTree(afterTree, parts.squadID)
      }
    }

    const classified = classifyGenomeAssetPath(key, {
      microToolReadonly,
      hookHasExecutableCommand,
      expertSquadHighRisk,
    })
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
  const hostPath = /(?:\b[A-Za-z]:\/(?:Users|home|var|opt|srv|projects|repos|work|myhexin)(?:\/|$)|\/(?:Users|home)\/[^\s"'`/]+)/i

  for (const [relPath, content] of files) {
    if (relPath === "genome.json") continue
    if (sanitizeMemoryText(content) !== content) {
      throw new GenomeSmokeBootError({
        scopeKey,
        code: "unsanitized_global_asset",
        message: `Global Genome asset ${relPath} contains unredacted credentials or inline secret material`,
      })
    }
    const normalizedContent = content.replace(/\\+/g, "/")
    if (hostPath.test(normalizedContent)) {
      throw new GenomeSmokeBootError({
        scopeKey,
        code: "unsanitized_global_asset",
        message: `Global Genome asset ${relPath} leaks an absolute host filesystem path`,
      })
    }
    for (const worktree of projectRoots) {
      const normalized = worktree.replaceAll("\\", "/")
      if (normalized.length >= 8 && normalizedContent.includes(normalized)) {
        throw new GenomeSmokeBootError({
          scopeKey,
          code: "unsanitized_global_asset",
          message: `Global Genome asset ${relPath} leaks a registered project path`,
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
  policy: GenomeMetaPolicy
}): { changedAssets: RsiChangedAssetRecord[]; requiredTier: RsiTier; policy: GenomeMetaPolicy } {
  const parsedManifest = GenomeManifestSchema.safeParse(input.manifest)
  if (!parsedManifest.success) {
    throw new GenomeSmokeBootError({
      scopeKey: input.scopeKey,
      code: "invalid_manifest",
      message: `Invalid genome.json manifest: ${parsedManifest.error.message}`,
    })
  }

  if (input.scope === "global") assertGlobalGenomeSanitized(input.scopeKey, input.candidateTree)
  const policy = input.policy
  let diffInfo: ReturnType<typeof computeChangedAssets>
  try {
    for (const key of input.candidateTree.keys()) {
      classifyGenomeAssetPath(key)
    }
    diffInfo = computeChangedAssets(input.beforeTree, input.candidateTree)
  } catch (error) {
    if (error instanceof RsiDomainError) throw error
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

  {
    const logicalAssets = new Set(diffInfo.changed.map(logicalAssetKey))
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
  const expertSquadBundles = new Map<string, Record<string, string>>()

  for (const [key, content] of input.candidateTree.entries()) {
    if (key === "genome.json" || key === "meta/policy.json") continue

    if (key.startsWith("expert-squads/")) {
      try {
        const parts = extractExpertSquadPathParts(key)
        if (!parts) throw new Error(`Invalid Expert Squad path ${key}`)
        let bucket = expertSquadBundles.get(parts.squadID)
        if (!bucket) {
          bucket = {}
          expertSquadBundles.set(parts.squadID, bucket)
        }
        bucket[parts.relativePath] = content
      } catch (error) {
        throw new GenomeSmokeBootError({
          scopeKey: input.scopeKey,
          code: "invalid_expert_squad",
          message: error instanceof Error ? error.message : String(error),
        })
      }
      continue
    }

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
        InvariantVerifier.parseHooks(content)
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

  for (const [squadID, files] of expertSquadBundles.entries()) {
    try {
      // Validate every bundle. computeChangedAssets already tiers changed bundles on both sides.
      validateGenomeExpertSquadBundle({ squadID, source: input.scope, files })
    } catch (error) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "invalid_expert_squad",
        message: `Invalid Expert Squad ${JSON.stringify(squadID)}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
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

  export function emitPointerChanged(scopeKey: string, scope: RsiScope, projectID: string | null) {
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

  export function verifyGitCommitReadable(scopeKey: string, repoDir: string, commitSha: string): void {
    if (commitSha === "factory") return
    if (!COMMIT_SHA_REGEX.test(commitSha))
      throw new GenomeRepositoryCorruptError({ scopeKey, repoPath: repoDir, message: "Invalid Git commit" })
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
    reportIntegrityFault?: boolean
  }): Promise<RsiPointerState> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const dir = repoPath(input.scope, projectID)

    if (projectID) await ensureInitialized({ scope: "global", reportIntegrityFault: input.reportIntegrityFault })
    return withKeyedLock(repoLocks, scopeKey, async () => {
      const existing = getPointerSync(input.scope, projectID)
      if (existing) {
        try {
          verifyGitCommitReadable(scopeKey, existing.repoPath, existing.activeCommit)
        } catch (error) {
          if (input.reportIntegrityFault && error instanceof GenomeRepositoryCorruptError) {
            GenomeTreeCache.reportIntegrityFault(scopeKey, existing.deployment.activationID, existing.activeCommit)
          }
          throw error
        }
        return existing
      }
      await fs.mkdir(dir, { recursive: true })
      if (!fsSync.existsSync(path.join(dir, ".git"))) await gitMustSucceed(dir, ["init", "-q"], "fast")
      Database.immediateTransaction((db) => {
        if (deployment(db, scopeKey)) return
        const now = Date.now(),
          id = crypto.randomUUID()
        db.insert(RsiOperationTable)
          .values({
            id,
            scope_key: scopeKey,
            correlation_id: id,
            idem: id,
            kind: "import",
            request: {},
            state: "activated",
            phase: "factory",
            commit_sha: "factory",
            due_ms: now,
            created_ms: now,
            updated_ms: now,
          })
          .run()
        db.insert(RsiActivationTable).values({ id, scope_key: scopeKey, commit_sha: "factory" }).run()
        db.insert(RsiGenomePointerTable)
          .values({
            scope_key: scopeKey,
            project_id: projectID,
            repo_path: dir,
            active_id: id,
            rev: 1,
            policy: { autoEvolveEnabled: true, revision: 1 },
            daily_micro: 2000000,
          })
          .run()
      })
      return getPointerSync(input.scope, projectID)!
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

  /**
   * Lightweight deployment identity fast-path (single primary-key join, zero budget/cycle/health aggregation)
   * for runtime cache keys, session pinning, and prompt/skill/hook resolution.
   */
  export function getDeploymentSync(
    scope: RsiScope,
    projectID?: string | null,
  ):
    | {
        scopeKey: string
        scope: RsiScope
        projectID: string | null
        repoPath: string
        factoryMode: boolean
        deployment: { scopeKey: string; activationID: string; commitSha: string; revision: number }
        activeCommit: string
        allowBuiltinToolEvolution: boolean
      }
    | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    if (!fsSync.existsSync(Database.Path())) return undefined
    const scopeKey = rsiScopeKey(scope, normalizedProjectID)
    return Database.use((db) => {
      const row = db.get<{
        project_id: string | null
        repo_path: string
        active_id: string
        rev: number
        policy: string
        commit_sha: string
      }>(sql`
        SELECT p.project_id, p.repo_path, p.active_id, p.rev, p.policy, a.commit_sha
        FROM rsi_genome_pointer p
        JOIN rsi_activation a ON a.id = p.active_id
        WHERE p.scope_key = ${scopeKey}`)
      if (!row) return undefined
      const factoryMode = isFactoryMode()
      const policy = typeof row.policy === "string" ? (JSON.parse(row.policy) as { allowBuiltinToolEvolution?: boolean }) : (row.policy as { allowBuiltinToolEvolution?: boolean })
      return {
        scopeKey,
        scope: row.project_id ? "project" : "global",
        projectID: row.project_id,
        repoPath: row.repo_path,
        factoryMode,
        deployment: {
          scopeKey,
          activationID: row.active_id,
          commitSha: row.commit_sha,
          revision: row.rev,
        },
        activeCommit: factoryMode ? "factory" : row.commit_sha,
        allowBuiltinToolEvolution: policy?.allowBuiltinToolEvolution === true,
      }
    })
  }

  export function getPointerSync(scope: RsiScope, projectID?: string | null): RsiPointerState | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    if (!fsSync.existsSync(Database.Path())) {
      return undefined
    }
    const scopeKey = rsiScopeKey(scope, normalizedProjectID)
    return Database.transaction((db) => {
      const row = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
      if (!row) return undefined
      const current = deployment(db, scopeKey)!
      const recovery = db.get<{ sha: string }>(
        sql`SELECT b.commit_sha sha FROM rsi_activation a JOIN rsi_activation b ON a.recovery_id=b.id WHERE a.id=${current.activationID}`,
      )
      const staged = db.get<{ id: string; commit_sha: string }>(
        sql`SELECT id,commit_sha FROM rsi_operation WHERE scope_key=${scopeKey} AND state='staged'`,
      )
      const budget = RsiBudgetLedger.totals(db, { scopeKey, day: new Date().toISOString().slice(0, 10) })
      const cycle = db.get<{ n: number }>(
        sql`SELECT count(*) n FROM rsi_operation WHERE scope_key=${scopeKey} AND ${completedEvolutionCycle}`,
      )!
      const latest = db.get<{ t: number }>(sql`SELECT max(
        coalesce((SELECT updated_ms FROM rsi_operation WHERE scope_key=${scopeKey} AND kind NOT IN ('import','observe') ORDER BY updated_ms DESC LIMIT 1), 0),
        coalesce((SELECT updated_ms FROM rsi_operation WHERE scope_key=${scopeKey} AND kind='observe' ORDER BY updated_ms DESC LIMIT 1), 0),
        coalesce((SELECT updated_ms FROM rsi_operation WHERE scope_key=${scopeKey} AND kind='import' ORDER BY updated_ms DESC LIMIT 1), 0)
      ) t`)!
      const stats = { n: cycle.n, t: latest.t ?? 0 }
      const health = healthStats(db, current.activationID)
      return RsiPointerStateSchema.parse({
        scopeKey,
        scope: row.project_id ? "project" : "global",
        projectID: row.project_id,
        repoPath: row.repo_path,
        factoryMode: isFactoryMode(),
        deployment: current,
        activeCommit: isFactoryMode() ? "factory" : current.commitSha,
        lastKnownGoodCommit: recovery?.sha ?? "factory",
        stagedOperationID: staged?.id ?? null,
        stagedCommit: staged?.commit_sha ?? null,
        consecutiveBootFailures: health.failures,
        activeCommitVerifiedRuns: health.verified,
        autoEvolveEnabled: row.policy.autoEvolveEnabled,
        projectAutoActivation: row.policy.projectAutoActivation === true,
        allowBuiltinToolEvolution: row.policy.allowBuiltinToolEvolution === true,
        triggerLimits,
        triggerPolicy: resolveTriggerPolicy(row.policy as unknown as OperatorPolicy),
        dailyBudgetUsd: row.daily_micro / 1e6,
        spentTodayUsd: budget.cost / 1e6,
        reservedBudgetUsd: budget.pending / 1e6,
        uncertainMicro: budget.uncertain,
        cycleCounter: stats.n,
        timeUpdated: stats.t,
      })
    })
  }
  export function healthStats(db: Database.TxOrDb, id: string, windowSize = 6) {
    if (!Number.isSafeInteger(windowSize) || windowSize <= 0) throw new RsiDomainError("invalid_request")
    return db.get<{ verified: number; failures: number; windowFailures: number; windowTotal: number }>(sql`
      WITH attributable AS (
        SELECT seq, class FROM rsi_runtime_health_event
        WHERE activation_id=${id} AND class IN ('verified','boot','resolve','contract','hook')
      ), recent AS (SELECT class FROM attributable ORDER BY seq DESC LIMIT ${windowSize})
      SELECT count(*) FILTER(WHERE class='verified') verified,
        count(*) FILTER(WHERE class!='verified' AND seq>coalesce((SELECT max(seq) FROM attributable WHERE class='verified'),0)) failures,
        (SELECT count(*) FROM recent WHERE class!='verified') windowFailures,
        (SELECT count(*) FROM recent) windowTotal
      FROM attributable`)!
  }

  type GenerationHistory = {
    commitSha: string
    activationID: string | null
    withdrawal: string | null
    declined: number
  }

  // Generation rows describe the proposal at creation. A later review or
  // rollback belongs to the activation chain, including re-use of a commit.
  function generationHistory(db: Database.TxOrDb, key: string, commits: string[]) {
    const facts = db.all<GenerationHistory>(sql`
      WITH requested AS (SELECT value sha FROM json_each(${JSON.stringify(commits)})),
      latest AS (
        SELECT commit_sha,max(rowid) position FROM rsi_activation
        WHERE scope_key=${key} AND commit_sha IN (SELECT sha FROM requested) GROUP BY commit_sha
      ), declined AS (
        SELECT DISTINCT commit_sha FROM rsi_operation
        WHERE scope_key=${key} AND state='rejected' AND json_extract(result,'$.reasonCode')='approval_rejected'
      )
      SELECT r.sha commitSha,a.id activationID,op.kind withdrawal,d.commit_sha IS NOT NULL declined
      FROM requested r
      LEFT JOIN latest l ON l.commit_sha=r.sha
      LEFT JOIN rsi_activation a ON a.rowid=l.position
      LEFT JOIN rsi_activation successor ON successor.prior_id=a.id AND successor.scope_key=a.scope_key
      LEFT JOIN rsi_operation op ON op.id=successor.id AND op.scope_key=a.scope_key
        AND op.kind IN ('rollback','circuit_break') AND op.state='activated'
      LEFT JOIN declined d ON d.commit_sha=r.sha`)
    return new Map(facts.map((fact) => [fact.commitSha, fact]))
  }

  export function toGenerationItem(
    row: typeof RsiGenomeGenerationTable.$inferSelect,
    pointer?: RsiPointerState,
    history = Database.use((db) => generationHistory(db, row.scope_key, [row.commit_sha]).get(row.commit_sha)!),
  ): RsiGenerationItem {
    const isActive = pointer?.activeCommit === row.commit_sha
    const isStaged = pointer?.stagedCommit === row.commit_sha
    const status = (): RsiGenerationItem["status"] => {
      if (isActive) return "active"
      if (isStaged) return "staged_l2"
      if (history.withdrawal) return "rolled_back"
      if (row.status === "pruned") return "pruned"
      if (history.activationID) return "active"
      if (history.declined || row.status === "rejected") return "rejected"
      return row.status === "rolled_back" ? "rolled_back" : "experimental"
    }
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
      status: status(),
      evaluationStatus: row.evaluation_status,
      passRate: row.pass_rate,
      holdoutPassRate: row.holdout_pass_rate,
      tokenDeltaPct: row.token_delta_pct,
      genomeBytes: row.genome_bytes,
      smokeBootOk: row.smoke_boot_ok !== 0,
      criticVerdict: row.critic_verdict,
      criticNotes: row.critic_notes,
      activationID: history.activationID,
      isActive,
      isLastKnownGood: pointer ? pointer.lastKnownGoodCommit === row.commit_sha : false,
      isStaged,
      timeCreated: row.time_created,
    })
  }

  export async function listGenerations(input: {
    scope: RsiScope
    projectID?: string | null
    limit?: number
  }): Promise<RsiGenerationItem[]> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    await ensureInitialized({ scope: input.scope, projectID })
    return generationPage(input)
  }

  export function generationPage(input: {
    scope: RsiScope
    projectID?: string | null
    limit?: number
  }): RsiGenerationItem[] {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const limit = Math.min(Math.max(input.limit ?? 30, 1), 100)
    return Database.transaction((db) => {
      const pointer = getPointerSync(input.scope, projectID)
      const rows = db
        .select()
        .from(RsiGenomeGenerationTable)
        .where(eq(RsiGenomeGenerationTable.scope_key, scopeKey))
        .orderBy(desc(RsiGenomeGenerationTable.time_created))
        .limit(limit)
        .all()
      const history = generationHistory(db, scopeKey, rows.map((row) => row.commit_sha))
      return rows.map((row) => toGenerationItem(row, pointer, history.get(row.commit_sha)!))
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
    await ensureInitialized({ scope: input.scope, projectID })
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
    const baseCommitSha = input.baseCommitSha ?? genRow?.parent_commits[0] ?? "factory"
    for (const sha of new Set([input.commitSha, baseCommitSha])) {
      if (sha === "factory" || sha === genRow?.commit_sha || genRow?.parent_commits.includes(sha)) continue
      const known = Database.use((db) => db.get(sql`
        SELECT 1 FROM rsi_genome_generation WHERE scope_key=${scopeKey} AND commit_sha=${sha}
        UNION ALL SELECT 1 FROM rsi_activation WHERE scope_key=${scopeKey} AND commit_sha=${sha} LIMIT 1
      `))
      if (!known) throw new RsiDomainError("generation_not_found", { scopeKey })
    }
    const diffText = diffGenomeTrees(readTreeSync({ ...input, commitSha: baseCommitSha }), readTreeSync(input))
    return {
      baseCommitSha,
      diffText,
      generation: genRow
        ? Database.transaction(() => toGenerationItem(genRow, getPointerSync(input.scope, projectID)))
        : null,
    }
  }
}

GenomeTreeCache.registerDeploymentProvider({
  read: (scope, projectID) => GenomeRepository.getPointerSync(scope, projectID),
  readDeployment: (scope, projectID) => GenomeRepository.getDeploymentSync(scope, projectID),
  integrityFault(scopeKey, activationID, commit) {
    // Failed admission may roll back before the session loop starts.
    // Record this pinned deployment outside its admitting transaction.
    try {
      Database.runOutsideContext(() =>
        Database.effect(async () => {
          try {
            await deploymentHealth.get().record({
              activationID,
              scopeKey,
              occurrenceID: "integrity:" + activationID,
              class: "resolve",
              integrityFault: true,
              evidenceRef: commit,
            })
          } catch (error) {
            log.warn("Failed to record Genome integrity fault", {
              scopeKey,
              activationID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }),
      )
    } catch (error) {
      log.warn("Failed to schedule Genome integrity fault", {
        scopeKey,
        activationID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
  hookFault(input) {
    try {
      Database.runOutsideContext(() =>
        Database.effect(async () => {
          try {
            await deploymentHealth.get().record({
              activationID: input.activationID,
              scopeKey: input.scopeKey,
              occurrenceID: input.occurrenceID,
              class: "hook",
              evidenceRef: input.detail,
            })
          } catch (error) {
            log.warn("Failed to record async Genome hook fault", {
              scopeKey: input.scopeKey,
              activationID: input.activationID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }),
      )
    } catch (error) {
      log.warn("Failed to record async Genome hook fault", {
        scopeKey: input.scopeKey,
        activationID: input.activationID,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
})
