import path from "node:path"
import Ajv from "ajv"
import { transform as transformTypeScript } from "sucrase"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { InvariantVerifier } from "./invariant-verifier"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { ProjectTable } from "@/project/project.sql"
import { Skill } from "@/skill/skill"
import { Database } from "@/storage/db"
import { GLOBAL_TOOL_ID_SET } from "@/tool/tool-id-catalog"
import { NamedError } from "@opencorvus-ai/util/error"
import { type RsiChangedAssetRecord } from "./rsi.sql"
import { extractExpertSquadPathParts, validateGenomeExpertSquadBundle } from "./expert-squad-genome"
import {
  GenomeManifestSchema,
  GenomeMicroToolSpecSchema,
  RsiDomainError,
  classifyGenomeAssetPath,
  type GenomeManifest,
  type GenomeMetaPolicy,
  type RsiScope,
  type RsiTier,
} from "./types"
import { logicalAssetKey, computeChangedAssets } from "./genome-assets"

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

function assertGlobalGenomeSanitized(scopeKey: string, files: Iterable<[string, string]>) {
  const projectRoots = Database.use((db) =>
    db
      .select({ worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .all()
      .map((row) => row.worktree)
      .filter((w) => Boolean(w && w !== "/")),
  )
  const hostPath =
    /(?:\b[A-Za-z]:\/(?:Users|home|var|opt|srv|projects|repos|work|myhexin)(?:\/|$)|\/(?:Users|home)\/[^\s"'`/]+)/i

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
