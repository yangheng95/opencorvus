import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { transform as transformTypeScript } from "sucrase"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { Global } from "@/global"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { ProjectTable } from "@/project/project.sql"
import { SkillNameSchema } from "@/skill/name"
import { SkillRequiredTools } from "@/skill/required-tools"
import { Database, and, desc, eq } from "@/storage/db"
import { GLOBAL_TOOL_ID_SET } from "@/tool/tool-id-catalog"
import { hostGit } from "@/util/git"
import { withKeyedLock } from "@/util/lock"
import { Log } from "@/util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import { DEFAULT_META_POLICY, FactoryGenomeAssets } from "./factory-assets"
import { GenomeTreeCache } from "./tree-cache"
import {
  RsiGenomeGenerationTable,
  RsiGenomePointerTable,
  type RsiChangedAssetRecord,
  type RsiCriticVerdict,
  type RsiGenerationOrigin,
  type RsiGenerationStatus,
} from "./rsi.sql"
import {
  GenomeManifestSchema,
  GenomeMetaPolicySchema,
  GenomeMicroToolSpecSchema,
  RsiGenerationItemSchema,
  RsiPointerSummarySchema,
  classifyGenomeAssetPath,
  rsiScopeKey,
  type GenomeManifest,
  type GenomeMetaPolicy,
  type RsiGenerationItem,
  type RsiPointerSummary,
  type RsiScope,
  type RsiTier,
} from "./types"

const log = Log.create({ service: "rsi.genome-repo" })

const COMMIT_SHA_REGEX = /^[a-f0-9]{40}$/
const MAX_PROMPT_OVERRIDE_BYTES = 64 * 1024
const MAX_CACHED_TREES = 48

const ALLOWED_HOOK_EVENTS = new Set([
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PreCompact",
  "Stop",
  "SubagentStop",
  "Notification",
])

const HooksSmokeSchema = z
  .object({
    hooks: z.record(
      z.string(),
      z.array(
        z
          .object({
            name: z.string().min(1).max(120).optional(),
            matcher: z.string().min(1).max(256).optional(),
            type: z.enum(["command", "http"]).optional(),
            command: z.string().min(1).optional(),
            url: z.string().url().optional(),
            headers: z.record(z.string(), z.string()).optional(),
            timeout_ms: z.number().int().min(100).max(120_000).optional(),
            cwd: z.string().min(1).optional(),
            env: z.record(z.string(), z.string()).optional(),
            enabled: z.boolean().optional(),
            async: z.boolean().optional(),
            fail_closed: z.boolean().optional(),
            allow_private_network: z.boolean().optional(),
          })
          .strict(),
      ),
    ),
  })
  .strict()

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
    ]),
    message: z.string(),
  }),
)

const repoLocks = new Map<string, Promise<unknown>>()
const pointerChangeListeners = new Set<(event: { scopeKey: string; scope: RsiScope; projectID: string | null }) => void>()

function gitEnv(): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "OpenCorvus Genome",
    GIT_AUTHOR_EMAIL: "genome@opencorvus.local",
    GIT_COMMITTER_NAME: "OpenCorvus Genome",
    GIT_COMMITTER_EMAIL: "genome@opencorvus.local",
  }
}

function cacheTree(scopeKey: string, commitSha: string, files: Readonly<Record<string, string>> | ReadonlyMap<string, string>) {
  return GenomeTreeCache.cacheTree(scopeKey, commitSha, files)
}

function snapshotFilePath(repoPath: string, commitSha: string): string {
  return GenomeTreeCache.snapshotFilePath(repoPath, commitSha)
}

async function persistSnapshotCache(repoPath: string, commitSha: string, tree: ReadonlyMap<string, string>) {
  const dir = path.join(repoPath, ".snapshots")
  await fs.mkdir(dir, { recursive: true })
  const obj = Object.fromEntries([...tree.entries()].sort(([a], [b]) => a.localeCompare(b)))
  const tmp = path.join(dir, `.${commitSha}.${process.pid}.${Date.now()}.tmp`)
  await fs.writeFile(tmp, JSON.stringify(obj), "utf8")
  await fs.rename(tmp, snapshotFilePath(repoPath, commitSha))
}

function totalTreeBytes(tree: ReadonlyMap<string, string>): number {
  let bytes = 0
  for (const [k, v] of tree.entries()) {
    if (k === "genome.json") continue
    bytes += Buffer.byteLength(v, "utf8")
  }
  return bytes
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
    let hookHasBlockingOrCommandWrite = false
    if (key.startsWith("micro-tools/")) {
      const base = key.replace(/\.(json|ts)$/, "")
      const specRaw = afterTree.get(`${base}.json`) ?? beforeTree.get(`${base}.json`)
      if (specRaw) {
        try {
          const parsed = JSON.parse(specRaw) as { readonly?: boolean }
          if (parsed.readonly === false) microToolReadonly = false
        } catch {}
      }
    } else if (key === "hooks/hooks.json" && next) {
      try {
        const parsed = JSON.parse(next) as { hooks?: Record<string, Array<{ fail_closed?: boolean; async?: boolean }>> }
        for (const [event, list] of Object.entries(parsed.hooks ?? {})) {
          if (event === "PreToolUse" || event === "PermissionRequest") {
            if (list.some((item) => item.fail_closed === true || item.async !== true)) {
              hookHasBlockingOrCommandWrite = true
            }
          }
        }
      } catch {}
    }

    const classified = classifyGenomeAssetPath(key, { microToolReadonly, hookHasBlockingOrCommandWrite })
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

  // Validate meta/policy.json if present
  const rawPolicy = input.candidateTree.get("meta/policy.json")
  let policy = DEFAULT_META_POLICY
  if (rawPolicy !== undefined) {
    try {
      policy = GenomeMetaPolicySchema.parse(JSON.parse(rawPolicy))
    } catch (error) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "invalid_manifest",
        message: `Invalid meta/policy.json: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  // Classify every path and compute diff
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
    // Pair micro-tool .json + .ts as one logical asset for budget counting
    const logicalAssets = new Set(
      diffInfo.changed.map((item) =>
        item.kind === "micro_tool" ? item.key.replace(/\.(json|ts)$/, "") : item.key,
      ),
    )
    if (logicalAssets.size > policy.max_changed_assets_per_cycle) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "budget_exceeded",
        message: `Annealed edit budget exceeded: changed ${logicalAssets.size} logical assets (limit ${policy.max_changed_assets_per_cycle})`,
      })
    }
    if (diffInfo.netBytesDelta > policy.max_net_byte_growth) {
      throw new GenomeSmokeBootError({
        scopeKey: input.scopeKey,
        code: "budget_exceeded",
        message: `Annealed byte growth exceeded: +${diffInfo.netBytesDelta} bytes (limit +${policy.max_net_byte_growth})`,
      })
    }
  }

  // Validate Prompts, Skills, Hooks, Micro-Tools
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
          const md = ConfigMarkdown.parseText(content, `genome:${key}`)
          const def = z
            .object({
              name: SkillNameSchema,
              description: z.string().trim().min(1),
              required_tools: SkillRequiredTools,
            })
            .passthrough()
            .parse(md.data)
          if (def.name !== skillDirName) {
            throw new Error(`Frontmatter name ${JSON.stringify(def.name)} must equal directory ${JSON.stringify(skillDirName)}`)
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
        const raw = JSON.parse(content)
        const parsed = HooksSmokeSchema.parse(raw)
        for (const [eventName, entries] of Object.entries(parsed.hooks)) {
          if (!ALLOWED_HOOK_EVENTS.has(eventName)) {
            throw new Error(`Unsupported hook event ${JSON.stringify(eventName)}`)
          }
          for (const entry of entries) {
            const kind = entry.type ?? (entry.url && !entry.command ? "http" : "command")
            if (kind === "command" && !entry.command) throw new Error("Command hook requires 'command'")
            if (kind === "http" && !entry.url) throw new Error("HTTP hook requires 'url'")
          }
        }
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

  async function writeWorkspaceExactly(repoDir: string, tree: ReadonlyMap<string, string>) {
    const existingEntries = await fs.readdir(repoDir, { withFileTypes: true }).catch(() => [])
    for (const entry of existingEntries) {
      if (entry.name === ".git" || entry.name === ".snapshots") continue
      await fs.rm(path.join(repoDir, entry.name), { recursive: true, force: true })
    }
    for (const [relPath, content] of tree.entries()) {
      const target = path.join(repoDir, ...relPath.split("/"))
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, content, "utf8")
    }
  }

  async function gitMustSucceed(repoDir: string, args: string[], profile: "fast" | "default" = "default") {
    const res = await hostGit(args, { cwd: repoDir, env: gitEnv(), timeoutProfile: profile })
    if (res.exitCode !== 0) {
      throw new Error(`Genome git ${args.join(" ")} failed (${res.exitCode}): ${res.stderr.toString().trim() || res.text().trim()}`)
    }
    return res.text()
  }

  export async function ensureInitialized(input: {
    scope: RsiScope
    projectID?: string | null
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const dir = repoPath(input.scope, projectID)

    return withKeyedLock(repoLocks, scopeKey, async () => {
      const existingRow = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )
      const gitDirExists = fsSync.existsSync(path.join(dir, ".git"))
      if (existingRow && gitDirExists && COMMIT_SHA_REGEX.test(existingRow.active_commit)) {
        const snapPath = snapshotFilePath(dir, existingRow.active_commit)
        if (!fsSync.existsSync(snapPath)) {
          await loadTreeFromGitCommitInternal(scopeKey, dir, existingRow.active_commit).catch(() => undefined)
        }
        return toPointerSummary(existingRow)
      }

      await fs.mkdir(dir, { recursive: true })
      if (!gitDirExists) {
        await gitMustSucceed(dir, ["init", "-q"], "fast")
        const excludeFile = path.join(dir, ".git", "info", "exclude")
        await fs.mkdir(path.dirname(excludeFile), { recursive: true })
        await fs.writeFile(excludeFile, ".snapshots/\n", "utf8")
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
        ["meta/policy.json", `${JSON.stringify(DEFAULT_META_POLICY, null, 2)}\n`],
      ])
      await writeWorkspaceExactly(dir, seedTree)
      await gitMustSucceed(dir, ["add", "-A"])
      const statusOut = (await gitMustSucceed(dir, ["status", "--porcelain"], "fast")).trim()
      let headSha = ""
      if (statusOut.length > 0) {
        await gitMustSucceed(dir, ["commit", "-q", "-m", seedManifest.title])
        headSha = (await gitMustSucceed(dir, ["rev-parse", "HEAD"], "fast")).trim()
      } else {
        const rev = await hostGit(["rev-parse", "HEAD"], { cwd: dir, env: gitEnv(), timeoutProfile: "fast" })
        if (rev.exitCode === 0 && COMMIT_SHA_REGEX.test(rev.text().trim())) {
          headSha = rev.text().trim()
        } else {
          await gitMustSucceed(dir, ["commit", "-q", "--allow-empty", "-m", seedManifest.title])
          headSha = (await gitMustSucceed(dir, ["rev-parse", "HEAD"], "fast")).trim()
        }
      }

      cacheTree(scopeKey, headSha, seedTree)
      await persistSnapshotCache(dir, headSha, seedTree)
      const bytes = totalTreeBytes(seedTree)

      Database.immediateTransaction((db) => {
        const current = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
        if (!current) {
          db.insert(RsiGenomePointerTable)
            .values({
              scope_key: scopeKey,
              scope: input.scope,
              project_id: projectID,
              repo_path: dir,
              active_commit: headSha,
              last_known_good_commit: headSha,
              staged_commit: null,
              pareto_commits: [headSha],
              consecutive_boot_failures: 0,
              auto_evolve_enabled: 1,
              daily_budget_usd: 2.0,
              spent_today_usd: 0,
              spent_day_utc: new Date(now).toISOString().slice(0, 10),
              cycle_counter: 0,
              time_created: now,
              time_updated: now,
            })
            .run()
        } else {
          db.update(RsiGenomePointerTable)
            .set({
              repo_path: dir,
              active_commit: headSha,
              last_known_good_commit: headSha,
              pareto_commits: current.pareto_commits.length ? current.pareto_commits : [headSha],
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        }

        const genExists = db
          .select({ sha: RsiGenomeGenerationTable.commit_sha })
          .from(RsiGenomeGenerationTable)
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, headSha),
            ),
          )
          .get()
        if (!genExists) {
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
              changed_assets: [],
              status: "active",
              pass_rate: 1,
              holdout_pass_rate: 1,
              token_delta_pct: 0,
              genome_bytes: bytes,
              smoke_boot_ok: 1,
              critic_verdict: "approved",
              critic_notes: "Initial factory-aligned seed commit",
              time_created: now,
              time_updated: now,
            })
            .run()
        }
      })

      const row = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!
      return toPointerSummary(row)
    })
  }

  async function loadTreeFromGitCommitInternal(
    scopeKey: string,
    repoDir: string,
    commitSha: string,
  ): Promise<ReadonlyMap<string, string>> {
    if (!COMMIT_SHA_REGEX.test(commitSha)) return new Map()
    const mem = GenomeTreeCache.readTreeSync({
      scope: scopeKey === "global" ? "global" : "project",
      commitSha,
      projectID: scopeKey.startsWith("project:") ? scopeKey.slice("project:".length) : null,
    })
    if (mem.size > 0) return mem

    const snapFile = snapshotFilePath(repoDir, commitSha)
    if (fsSync.existsSync(snapFile)) {
      try {
        const parsed = JSON.parse(await fs.readFile(snapFile, "utf8")) as Record<string, string>
        return cacheTree(scopeKey, commitSha, parsed)
      } catch {}
    }

    const lsOut = await gitMustSucceed(repoDir, ["ls-tree", "-r", "--name-only", commitSha], "fast")
    const files = lsOut
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => Boolean(line && !line.startsWith(".snapshots/")))
    const entries = new Map<string, string>()
    for (const rel of files) {
      const content = await gitMustSucceed(repoDir, ["show", `${commitSha}:${rel}`], "fast")
      entries.set(rel, content)
    }
    const cached = cacheTree(scopeKey, commitSha, entries)
    await persistSnapshotCache(repoDir, commitSha, cached).catch(() => undefined)
    return cached
  }

  /**
   * Synchronous zero-subprocess read for hot-path prompt/tool/hook/skill assembly.
   * Reads from bounded in-memory LRU cache or the commit's immutable `.snapshots/<sha>.json`.
   */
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
    if (isFactoryMode() || !input.commitSha || input.commitSha === "factory") return new Map()
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    return loadTreeFromGitCommitInternal(scopeKey, repoPath(input.scope, projectID), input.commitSha)
  }

  export function getPointerSync(scope: RsiScope, projectID?: string | null): RsiPointerSummary | undefined {
    const normalizedProjectID = scope === "project" ? (projectID ?? null) : null
    if (scope === "project" && !normalizedProjectID) return undefined
    const targetRepoDir = repoPath(scope, normalizedProjectID)
    if (!fsSync.existsSync(targetRepoDir) || !fsSync.existsSync(Database.Path())) {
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
        autoEvolveEnabled: row.auto_evolve_enabled !== 0,
        dailyBudgetUsd: row.daily_budget_usd,
        spentTodayUsd: Number(spentToday.toFixed(4)),
        cycleCounter: row.cycle_counter,
        timeUpdated: row.time_updated,
      }),
    )
  }

  export async function commitCandidate(input: {
    scope: RsiScope
    projectID?: string | null
    parentCommit?: string
    tier: RsiTier
    origin: RsiGenerationOrigin
    title: string
    hypothesis: string
    mutate: (draft: Map<string, string>) => void | Promise<void>
    allowManualBudgetBypass?: boolean
    passRate?: number | null
    holdoutPassRate?: number | null
    tokenDeltaPct?: number | null
    criticVerdict?: RsiCriticVerdict
    criticNotes?: string | null
    autoActivate?: boolean
    stageForL2?: boolean
  }): Promise<{ commitSha: string; generation: RsiGenerationItem; pointer: RsiPointerSummary }> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const initialized = await ensureInitialized({ scope: input.scope, projectID })
    const dir = initialized.repoPath

    return withKeyedLock(repoLocks, scopeKey, async () => {
      const pointerRow = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!
      const baseCommit =
        input.parentCommit && COMMIT_SHA_REGEX.test(input.parentCommit)
          ? input.parentCommit
          : pointerRow.active_commit

      const beforeTree = COMMIT_SHA_REGEX.test(baseCommit)
        ? await loadTreeFromGitCommitInternal(scopeKey, dir, baseCommit)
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

      const finalManifest: GenomeManifest = {
        ...preliminaryManifest,
        changed_assets: verified.changedAssets,
      }
      draft.set("genome.json", `${JSON.stringify(finalManifest, null, 2)}\n`)

      // Checkout baseCommit detached, write exact tree, commit on candidate ref, and restore active workspace
      if (COMMIT_SHA_REGEX.test(baseCommit)) {
        await gitMustSucceed(dir, ["checkout", "-q", "--detach", baseCommit], "fast")
      }
      await writeWorkspaceExactly(dir, draft)
      await gitMustSucceed(dir, ["add", "-A"])
      await gitMustSucceed(dir, ["commit", "-q", "-m", `[Tier ${input.tier} · ${input.origin}] ${finalManifest.title}`])
      const commitSha = (await gitMustSucceed(dir, ["rev-parse", "HEAD"], "fast")).trim()
      await gitMustSucceed(dir, ["branch", "-f", `gen-${commitSha.slice(0, 10)}`, commitSha], "fast")

      cacheTree(scopeKey, commitSha, draft)
      await persistSnapshotCache(dir, commitSha, draft)

      const bytes = totalTreeBytes(draft)
      const requiresL2 = input.stageForL2 === true || (input.autoActivate && input.tier >= 3 && input.origin !== "manual")
      const shouldActivate = input.autoActivate === true && !requiresL2

      const status: RsiGenerationStatus = shouldActivate
        ? "active"
        : requiresL2
          ? "staged_l2"
          : "experimental"

      if (shouldActivate) {
        await gitMustSucceed(dir, ["checkout", "-q", "--detach", commitSha], "fast")
      } else if (COMMIT_SHA_REGEX.test(pointerRow.active_commit)) {
        await gitMustSucceed(dir, ["checkout", "-q", "--detach", pointerRow.active_commit], "fast")
      }

      Database.immediateTransaction((db) => {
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
            tier: input.tier,
            origin: input.origin,
            title: finalManifest.title,
            hypothesis: finalManifest.hypothesis,
            changed_assets: verified.changedAssets,
            status,
            pass_rate: input.passRate ?? null,
            holdout_pass_rate: input.holdoutPassRate ?? null,
            token_delta_pct: input.tokenDeltaPct ?? null,
            genome_bytes: bytes,
            smoke_boot_ok: 1,
            critic_verdict: input.criticVerdict ?? (input.origin === "manual" ? "approved" : "skipped"),
            critic_notes: input.criticNotes ?? null,
            time_created: now,
            time_updated: now,
          })
          .onConflictDoUpdate({
            target: [RsiGenomeGenerationTable.scope_key, RsiGenomeGenerationTable.commit_sha],
            set: {
              status,
              pass_rate: input.passRate ?? null,
              holdout_pass_rate: input.holdoutPassRate ?? null,
              token_delta_pct: input.tokenDeltaPct ?? null,
              critic_verdict: input.criticVerdict ?? "skipped",
              critic_notes: input.criticNotes ?? null,
              time_updated: now,
            },
          })
          .run()

        if (shouldActivate) {
          const nextPareto = computeParetoCommitList(db, scopeKey, commitSha)
          db.update(RsiGenomePointerTable)
            .set({
              active_commit: commitSha,
              // Manual & Tier 1 smoke-verified edits advance last_known_good once prior active was healthy
              last_known_good_commit:
                pointerRow.consecutive_boot_failures === 0 ? pointerRow.active_commit : pointerRow.last_known_good_commit,
              staged_commit: pointerRow.staged_commit === commitSha ? null : pointerRow.staged_commit,
              pareto_commits: nextPareto,
              consecutive_boot_failures: 0,
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        } else if (requiresL2) {
          db.update(RsiGenomePointerTable)
            .set({
              staged_commit: commitSha,
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        }
      })

      if (shouldActivate || requiresL2) {
        emitPointerChanged(scopeKey, input.scope, projectID)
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

  function computeParetoCommitList(
    db: Database.TxOrDb,
    scopeKey: string,
    alwaysIncludeCommit?: string,
  ): string[] {
    const candidates = db
      .select()
      .from(RsiGenomeGenerationTable)
      .where(eq(RsiGenomeGenerationTable.scope_key, scopeKey))
      .orderBy(desc(RsiGenomeGenerationTable.time_created))
      .limit(32)
      .all()
      .filter((row) => row.smoke_boot_ok === 1 && row.status !== "rejected" && row.status !== "rolled_back")

    // Multi-objective Pareto non-dominated set over:
    // maximize holdout_pass_rate, maximize pass_rate, minimize genome_bytes, minimize token_delta_pct
    const frontier: string[] = []
    for (const item of candidates) {
      const itemHoldout = item.holdout_pass_rate ?? item.pass_rate ?? 0.5
      const itemPass = item.pass_rate ?? 0.5
      const itemBytes = item.genome_bytes
      const itemTok = item.token_delta_pct ?? 0

      const dominated = candidates.some((other) => {
        if (other.commit_sha === item.commit_sha) return false
        const otherHoldout = other.holdout_pass_rate ?? other.pass_rate ?? 0.5
        const otherPass = other.pass_rate ?? 0.5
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
    if (alwaysIncludeCommit && COMMIT_SHA_REGEX.test(alwaysIncludeCommit) && !frontier.includes(alwaysIncludeCommit)) {
      frontier.unshift(alwaysIncludeCommit)
    }
    return frontier.slice(0, 8)
  }

  export async function promoteCommit(input: {
    scope: RsiScope
    projectID?: string | null
    commitSha: string
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const initialized = await ensureInitialized({ scope: input.scope, projectID })

    return withKeyedLock(repoLocks, scopeKey, async () => {
      const tree = await loadTreeFromGitCommitInternal(scopeKey, initialized.repoPath, input.commitSha)
      const manifestRaw = tree.get("genome.json")
      if (!manifestRaw) throw new Error(`Commit ${input.commitSha} contains no genome.json`)
      const manifest = GenomeManifestSchema.parse(JSON.parse(manifestRaw))
      const parentSha = manifest.parent_commits[0]
      const beforeTree =
        parentSha && COMMIT_SHA_REGEX.test(parentSha)
          ? await loadTreeFromGitCommitInternal(scopeKey, initialized.repoPath, parentSha)
          : new Map<string, string>()

      verifyGenomeSmokeBoot({
        scopeKey,
        scope: input.scope,
        beforeTree,
        candidateTree: tree,
        manifest,
        allowManualBudgetBypass: true,
      })

      await gitMustSucceed(initialized.repoPath, ["checkout", "-q", "--detach", input.commitSha], "fast")
      const now = Date.now()

      Database.immediateTransaction((db) => {
        const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()!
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
        const pareto = computeParetoCommitList(db, scopeKey, input.commitSha)
        db.update(RsiGenomePointerTable)
          .set({
            active_commit: input.commitSha,
            last_known_good_commit:
              ptr.consecutive_boot_failures === 0 && COMMIT_SHA_REGEX.test(ptr.active_commit)
                ? ptr.active_commit
                : ptr.last_known_good_commit,
            staged_commit: ptr.staged_commit === input.commitSha ? null : ptr.staged_commit,
            pareto_commits: pareto,
            consecutive_boot_failures: 0,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()
      })

      emitPointerChanged(scopeKey, input.scope, projectID)
      return getPointerSync(input.scope, projectID)!
    })
  }

  export async function rollback(input: {
    scope: RsiScope
    projectID?: string | null
    target: string
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const initialized = await ensureInitialized({ scope: input.scope, projectID })

    return withKeyedLock(repoLocks, scopeKey, async () => {
      const ptr = Database.use((db) =>
        db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
      )!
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
        await loadTreeFromGitCommitInternal(scopeKey, initialized.repoPath, targetCommit)
        await gitMustSucceed(initialized.repoPath, ["checkout", "-q", "--detach", targetCommit], "fast")
      }

      const now = Date.now()
      Database.immediateTransaction((db) => {
        if (COMMIT_SHA_REGEX.test(ptr.active_commit) && ptr.active_commit !== targetCommit) {
          db.update(RsiGenomeGenerationTable)
            .set({ status: "rolled_back", time_updated: now })
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, ptr.active_commit),
              ),
            )
            .run()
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
        }
        db.update(RsiGenomePointerTable)
          .set({
            active_commit: targetCommit,
            consecutive_boot_failures: 0,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()
      })

      emitPointerChanged(scopeKey, input.scope, projectID)
      return getPointerSync(input.scope, projectID)!
    })
  }

  /**
   * Circuit-breaker health monitor: healthy sessions promote `active_commit` to `last_known_good_commit`;
   * repeated consecutive boot/protocol failures automatically revert `active_commit` to `last_known_good_commit`.
   */
  export function recordRuntimeHealthOutcome(input: {
    scope: RsiScope
    projectID?: string | null
    healthy: boolean
  }): { rolledBack: boolean; activeCommit: string } {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    let rolledBack = false
    let activeCommit = "factory"

    Database.immediateTransaction((db) => {
      const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
      if (!ptr) return
      const now = Date.now()
      activeCommit = ptr.active_commit
      if (input.healthy) {
        if (ptr.consecutive_boot_failures > 0 || ptr.last_known_good_commit !== ptr.active_commit) {
          db.update(RsiGenomePointerTable)
            .set({
              consecutive_boot_failures: 0,
              last_known_good_commit: ptr.active_commit,
              time_updated: now,
            })
            .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
            .run()
        }
        return
      }

      const nextFailures = ptr.consecutive_boot_failures + 1
      const tree = readTreeSync({ scope: input.scope, commitSha: ptr.active_commit, projectID })
      let maxFailures = DEFAULT_META_POLICY.circuit_breaker_max_failures
      const rawPolicy = tree.get("meta/policy.json")
      if (rawPolicy) {
        try {
          maxFailures = GenomeMetaPolicySchema.parse(JSON.parse(rawPolicy)).circuit_breaker_max_failures
        } catch {}
      }

      if (nextFailures >= maxFailures && ptr.active_commit !== ptr.last_known_good_commit) {
        rolledBack = true
        activeCommit = ptr.last_known_good_commit
        db.update(RsiGenomeGenerationTable)
          .set({ status: "rolled_back", critic_notes: `Circuit-breaker auto-rollback after ${nextFailures} failures`, time_updated: now })
          .where(
            and(
              eq(RsiGenomeGenerationTable.scope_key, scopeKey),
              eq(RsiGenomeGenerationTable.commit_sha, ptr.active_commit),
            ),
          )
          .run()
        if (COMMIT_SHA_REGEX.test(ptr.last_known_good_commit)) {
          db.update(RsiGenomeGenerationTable)
            .set({ status: "active", time_updated: now })
            .where(
              and(
                eq(RsiGenomeGenerationTable.scope_key, scopeKey),
                eq(RsiGenomeGenerationTable.commit_sha, ptr.last_known_good_commit),
              ),
            )
            .run()
        }
        db.update(RsiGenomePointerTable)
          .set({
            active_commit: ptr.last_known_good_commit,
            consecutive_boot_failures: 0,
            time_updated: now,
          })
          .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
          .run()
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

    if (rolledBack) {
      emitPointerChanged(scopeKey, input.scope, projectID)
    }
    return { rolledBack, activeCommit }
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
      changedAssets: row.changed_assets,
      status: row.status,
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

  export async function recordBudgetSpend(input: {
    scope: RsiScope
    projectID?: string | null
    costUsd: number
    incrementCycle?: boolean
  }) {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const todayUtc = new Date().toISOString().slice(0, 10)
    const now = Date.now()
    Database.immediateTransaction((db) => {
      const ptr = db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get()
      if (!ptr) return
      const priorSpend = ptr.spent_day_utc === todayUtc ? ptr.spent_today_usd : 0
      db.update(RsiGenomePointerTable)
        .set({
          spent_day_utc: todayUtc,
          spent_today_usd: Math.max(0, priorSpend + Math.max(0, input.costUsd)),
          cycle_counter: ptr.cycle_counter + (input.incrementCycle ? 1 : 0),
          time_updated: now,
        })
        .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
        .run()
    })
  }

  export async function updateSettings(input: {
    scope: RsiScope
    projectID?: string | null
    autoEvolveEnabled?: boolean
    dailyBudgetUsd?: number
  }): Promise<RsiPointerSummary> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    await ensureInitialized({ scope: input.scope, projectID })
    const now = Date.now()
    Database.immediateTransaction((db) => {
      db.update(RsiGenomePointerTable)
        .set({
          ...(input.autoEvolveEnabled !== undefined ? { auto_evolve_enabled: input.autoEvolveEnabled ? 1 : 0 } : {}),
          ...(input.dailyBudgetUsd !== undefined ? { daily_budget_usd: input.dailyBudgetUsd } : {}),
          time_updated: now,
        })
        .where(eq(RsiGenomePointerTable.scope_key, scopeKey))
        .run()
    })
    return getPointerSync(input.scope, projectID)!
  }

  export function factoryContent(assetPath: string): string | null {
    return FactoryGenomeAssets.get(assetPath) ?? null
  }
}

GenomeTreeCache.registerPointerReader((scope, projectID) => GenomeRepository.getPointerSync(scope, projectID))
