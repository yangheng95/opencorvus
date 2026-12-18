import { createHash } from "node:crypto"
import z from "zod"
import { ConfigMarkdown } from "@/config/markdown"
import { ProjectInstanceContext } from "@/project/instance-context"
import { SkillNameSchema } from "@/skill/name"
import { FactoryGenomeAssets } from "./factory-assets"
import { GenomeTreeCache, type SessionGenomePin } from "./tree-cache"
import {
  GenomeRuntimeFault,
  GenomeMetaPolicySchema,
  RsiDomainError,
  GenomeMicroToolSpecSchema,
  RsiAssetContentResponseSchema,
  RsiAssetFileEntrySchema,
  RsiAssetInventoryCountsSchema,
  classifyGenomeAssetPath,
  normalizeModelFamily,
  type GenomeMetaPolicy,
  type GenomeMicroToolSpec,
  type RsiAssetContentResponse,
  type RsiAssetFileEntry,
  type RsiAssetInventoryCounts,
  type RsiScope,
} from "./types"

export type { SessionGenomePin } from "./tree-cache"

export interface ResolvedGenomeMicroTool {
  readonly spec: GenomeMicroToolSpec
  readonly code: string
  readonly source: "global" | "project"
}

export interface ResolvedGenomeSkill {
  readonly name: string
  readonly skillMarkdown: string
  readonly supportingFiles: Readonly<Record<string, string>>
  readonly source: "global" | "project"
  readonly bundleKey: string
}

export namespace GenomeOverlayResolver {
  function currentProjectID(): string | null {
    try {
      const instance = ProjectInstanceContext.tryUse()
      return instance?.project?.id ?? null
    } catch {
      return null
    }
  }

  export function readSessionPin(sessionID?: string): SessionGenomePin | undefined {
    if (!sessionID) return undefined
    if (GenomeTreeCache.isFactoryMode()) {
      return {
        globalCommit: "factory",
        projectCommit: "factory",
        projectID: currentProjectID(),
        modelFamily: "general",
        factoryRevision: GenomeTreeCache.factoryRevision(),
      }
    }
    return GenomeTreeCache.getSessionPinProvider()?.readSessionPin(sessionID)
  }

  export function ensureSessionPin(input: {
    sessionID?: string
    projectID?: string | null
    providerID?: string | null
    modelID?: string | null
  }): SessionGenomePin {
    const projectID = input.projectID !== undefined ? input.projectID : currentProjectID()
    const modelFamily = normalizeModelFamily(input.modelID, input.providerID)
    const factoryRevision = GenomeTreeCache.factoryRevision()
    if (GenomeTreeCache.isFactoryMode()) {
      return {
        globalCommit: "factory",
        projectCommit: "factory",
        projectID,
        modelFamily,
        factoryRevision,
      }
    }
    const viaProvider = GenomeTreeCache.getSessionPinProvider()?.ensureSessionPin(input)
    if (viaProvider) return viaProvider

    const globalCommit = GenomeTreeCache.getPointerSync("global")?.activeCommit ?? "factory"
    const projectCommit = projectID
      ? (GenomeTreeCache.getPointerSync("project", projectID)?.activeCommit ?? "factory")
      : "factory"
    return {
      globalCommit,
      projectCommit,
      projectID,
      modelFamily,
      factoryRevision,
    }
  }

  function layersFor(options?: {
    sessionID?: string
    projectID?: string | null
    providerID?: string | null
    modelID?: string | null
    pin?: SessionGenomePin
    ignoreAmbientPin?: boolean
  }) {
    const ambientPin = options?.ignoreAmbientPin ? undefined : GenomeTreeCache.currentPin()
    const pin: SessionGenomePin =
      options?.pin ??
      (options?.sessionID
        ? ensureSessionPin({
            sessionID: options.sessionID,
            projectID: options.projectID,
            providerID: options.providerID,
            modelID: options.modelID,
          })
        : ambientPin &&
            (options?.projectID === undefined ||
              options.projectID === null ||
              ambientPin.projectID === options.projectID)
          ? {
              ...ambientPin,
              ...(options?.projectID === null ? { projectID: null, projectCommit: "factory" } : {}),
              ...(options?.modelID || options?.providerID
                ? { modelFamily: normalizeModelFamily(options.modelID, options.providerID) }
                : {}),
            }
          : {
              globalCommit: GenomeTreeCache.isFactoryMode()
                ? "factory"
                : (GenomeTreeCache.getPointerSync("global")?.activeCommit ?? "factory"),
              projectCommit: GenomeTreeCache.isFactoryMode()
                ? "factory"
                : (() => {
                    const pid = options?.projectID !== undefined ? options.projectID : currentProjectID()
                    return pid ? (GenomeTreeCache.getPointerSync("project", pid)?.activeCommit ?? "factory") : "factory"
                  })(),
              projectID: options?.projectID !== undefined ? options.projectID : currentProjectID(),
              modelFamily: normalizeModelFamily(options?.modelID, options?.providerID),
              factoryRevision: GenomeTreeCache.factoryRevision(),
            })

    const globalTree = GenomeTreeCache.readTreeSync({ scope: "global", commitSha: pin.globalCommit })
    const projectTree =
      pin.projectID && pin.projectCommit !== "factory"
        ? GenomeTreeCache.readTreeSync({
            scope: "project",
            commitSha: pin.projectCommit,
            projectID: pin.projectID,
          })
        : new Map<string, string>()

    return { pin, globalTree, projectTree }
  }

  /**
   * Resolve a text/prompt/meta asset through:
   * ProjectGenome ∘ GlobalModelFamilySlice ∘ GlobalGenome ∘ FactoryBuiltin
   */
  export function resolveText(
    assetPath: string,
    options?: {
      sessionID?: string
      projectID?: string | null
      providerID?: string | null
      modelID?: string | null
      pin?: SessionGenomePin
      ignoreAmbientPin?: boolean
      fallback?: string
    },
  ): { content: string; source: "project" | "model_slice" | "global" | "factory" } {
    const clean = assetPath.replaceAll("\\", "/").replace(/^\/+/, "")
    const { pin, globalTree, projectTree } = layersFor(options)

    return resolveInTrees(clean, globalTree, projectTree, pin.modelFamily, options?.fallback)
  }

  export function resolveInTrees(
    clean: string,
    globalTree: ReadonlyMap<string, string>,
    projectTree: ReadonlyMap<string, string>,
    modelFamily: string,
    defaultText?: string,
  ): { content: string; source: "project" | "model_slice" | "global" | "factory" } {
    const projectHit = projectTree.get(clean)
    if (projectHit !== undefined) {
      return { content: projectHit, source: "project" }
    }

    if (modelFamily && modelFamily !== "general" && clean.startsWith("prompts/")) {
      const sliceKey = `overrides/models/${modelFamily}/${clean}`
      const projectSlice = projectTree.get(sliceKey)
      if (projectSlice !== undefined) return { content: projectSlice, source: "project" }
      const globalSlice = globalTree.get(sliceKey)
      if (globalSlice !== undefined) return { content: globalSlice, source: "model_slice" }
    }

    const globalHit = globalTree.get(clean)
    if (globalHit !== undefined) {
      return { content: globalHit, source: "global" }
    }

    const factoryHit = FactoryGenomeAssets.get(clean) ?? defaultText ?? ""
    return { content: factoryHit, source: "factory" }
  }

  export function resolvePrompt(
    assetPath: string,
    fallback: string,
    options?: {
      sessionID?: string
      projectID?: string | null
      providerID?: string | null
      modelID?: string | null
      pin?: SessionGenomePin
    },
  ): string {
    return resolveText(assetPath, { ...options, fallback }).content
  }

  export function resolveToolDescription(
    toolID: string,
    defaultDescription: string,
    options?: {
      sessionID?: string
      projectID?: string | null
      providerID?: string | null
      modelID?: string | null
      pin?: SessionGenomePin
    },
  ): string {
    const assetPath = FactoryGenomeAssets.toolPromptPath(toolID) ?? `prompts/tools/${toolID}.txt`
    const resolved = resolveText(assetPath, options)
    if (resolved.source === "factory") return defaultDescription
    return resolved.content
  }

  export function resolveMetaPolicy(options?: {
    projectID?: string | null
    pin?: SessionGenomePin
    ignoreAmbientPin?: boolean
  }): GenomeMetaPolicy {
    const raw = resolveText("meta/policy.json", options).content
    try {
      return GenomeMetaPolicySchema.parse(JSON.parse(raw))
    } catch {
      const key = options?.projectID ? "project:" + options.projectID : "global"
      throw new GenomeRuntimeFault(key, "contract", "meta/policy.json", "policy")
    }
  }

  export function resolveHooksJson(options: {
    scope: "global" | "project"
    projectID?: string | null
    pin?: SessionGenomePin
  }): unknown | undefined {
    if (GenomeTreeCache.isFactoryMode()) return undefined
    const activePin = options.pin ?? GenomeTreeCache.currentPin()
    if (options.scope === "global") {
      const commit = activePin?.globalCommit ?? GenomeTreeCache.getPointerSync("global")?.activeCommit ?? "factory"
      const raw = GenomeTreeCache.readTreeSync({ scope: "global", commitSha: commit }).get("hooks/hooks.json")
      if (!raw) return undefined
      try {
        return JSON.parse(raw)
      } catch {
        throw new GenomeRuntimeFault("global", "hook", "hooks/hooks.json", commit)
      }
    }
    const pid = options.projectID !== undefined ? options.projectID : (activePin?.projectID ?? currentProjectID())
    if (!pid) return undefined
    const commit =
      activePin && activePin.projectID === pid
        ? activePin.projectCommit
        : (GenomeTreeCache.getPointerSync("project", pid)?.activeCommit ?? "factory")
    const raw = GenomeTreeCache.readTreeSync({ scope: "project", commitSha: commit, projectID: pid }).get(
      "hooks/hooks.json",
    )
    if (!raw) return undefined
    try {
      return JSON.parse(raw)
    } catch {
      throw new GenomeRuntimeFault("project:" + pid, "hook", "hooks/hooks.json", commit)
    }
  }

  export function resolveMicroTools(options?: {
    sessionID?: string
    projectID?: string | null
    pin?: SessionGenomePin
  }): ResolvedGenomeMicroTool[] {
    const { pin, globalTree, projectTree } = layersFor(options)
    const merged = new Map<string, ResolvedGenomeMicroTool>()

    const collectFrom = (tree: ReadonlyMap<string, string>, source: "global" | "project") => {
      for (const [key, content] of tree.entries()) {
        const match = /^micro-tools\/([a-z][a-z0-9_]{2,63})\.json$/.exec(key)
        if (!match) continue
        const id = match[1]!
        const code = tree.get(`micro-tools/${id}.ts`)

        const parsed = GenomeMicroToolSpecSchema.safeParse(safeJsonParse(content))
        if (!code || !parsed.success || parsed.data.id !== id)
          throw new GenomeRuntimeFault(
            source === "project" ? "project:" + pin.projectID : "global",
            "contract",
            key,
            id,
          )
        merged.set(id, { spec: parsed.data, code, source })
      }
    }

    collectFrom(globalTree, "global")
    collectFrom(projectTree, "project")
    return [...merged.values()].sort((a, b) => a.spec.id.localeCompare(b.spec.id))
  }

  export function resolveSkills(options?: {
    projectID?: string | null
    pin?: SessionGenomePin
  }): ResolvedGenomeSkill[] {
    const { pin, globalTree, projectTree } = layersFor(options)
    const skills = new Map<string, ResolvedGenomeSkill>()

    const collectFrom = (tree: ReadonlyMap<string, string>, source: "global" | "project") => {
      const grouped = new Map<string, { skillMd?: string; files: Record<string, string> }>()
      for (const [key, content] of tree.entries()) {
        if (!key.startsWith("skills/")) continue
        const rest = key.slice("skills/".length)
        const slash = rest.indexOf("/")
        if (slash <= 0) continue
        const name = rest.slice(0, slash)
        const rel = rest.slice(slash + 1)
        if (!rel) continue
        let entry = grouped.get(name)
        if (!entry) {
          entry = { files: {} }
          grouped.set(name, entry)
        }
        if (rel === "SKILL.md") entry.skillMd = content
        else entry.files[rel] = content
      }
      for (const [name, entry] of grouped.entries()) {
        if (!entry.skillMd) continue
        try {
          const md = ConfigMarkdown.parseText(entry.skillMd, `genome:${source}:${name}`)
          const def = z
            .object({
              name: SkillNameSchema,
              description: z.string().trim().min(1),
            })
            .passthrough()
            .parse(md.data)
          if (def.name !== name) throw new Error("Skill bundle identity mismatch")
          const bundleKey = createHash("sha256")
            .update(JSON.stringify({ source, name, skill: entry.skillMd, files: entry.files }))
            .digest("hex")
          skills.set(name, {
            name,
            skillMarkdown: entry.skillMd,
            supportingFiles: entry.files,
            source,
            bundleKey,
          })
        } catch {
          throw new GenomeRuntimeFault(
            source === "project" ? "project:" + pin.projectID : "global",
            "contract",
            "skills/" + name + "/SKILL.md",
            name,
          )
        }
      }
    }

    collectFrom(globalTree, "global")
    collectFrom(projectTree, "project")
    return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  export function computeInventory(tree: ReadonlyMap<string, string>): RsiAssetInventoryCounts {
    let prompts = 0
    let skills = 0
    let microTools = 0
    let hooks = 0
    let meta = 0
    let totalBytes = 0

    for (const [key, content] of tree.entries()) {
      if (key === "genome.json") continue
      totalBytes += Buffer.byteLength(content, "utf8")
      if (key.startsWith("prompts/") || key.startsWith("overrides/models/")) prompts++
      else if (key.startsWith("skills/") && key.endsWith("/SKILL.md")) skills++
      else if (key.startsWith("micro-tools/") && key.endsWith(".json")) microTools++
      else if (key === "hooks/hooks.json") hooks++
      else if (key.startsWith("meta/")) meta++
    }

    return RsiAssetInventoryCountsSchema.parse({
      prompts,
      skills,
      microTools,
      hooks,
      meta,
      totalBytes,
    })
  }

  export function listEffectiveAssetFiles(options?: {
    scope: RsiScope
    projectID?: string | null
  }): RsiAssetFileEntry[] {
    const scope = options?.scope ?? "global"
    const projectID = scope === "project" ? (options?.projectID ?? currentProjectID()) : null
    const { globalTree, projectTree } = layersFor({ projectID, ignoreAmbientPin: true })
    const scopeTree = scope === "project" ? projectTree : globalTree

    const allPaths = new Set<string>([
      ...FactoryGenomeAssets.keys(),
      ...globalTree.keys(),
      ...(scope === "project" ? projectTree.keys() : []),
    ])
    allPaths.delete("genome.json")

    const entries: RsiAssetFileEntry[] = []
    for (const key of [...allPaths].sort()) {
      try {
        const classified = classifyGenomeAssetPath(key)
        const resolved = resolveText(key, { projectID, ignoreAmbientPin: true })
        entries.push(
          RsiAssetFileEntrySchema.parse({
            path: key,
            kind: classified.kind,
            tier: classified.tier,
            overriddenInScope: scopeTree.has(key),
            effectiveSource: resolved.source,
            bytes: Buffer.byteLength(resolved.content, "utf8"),
          }),
        )
      } catch {}
    }
    return entries
  }

  export function readAssetContent(input: {
    scope: RsiScope
    path: string
    projectID?: string | null
  }): RsiAssetContentResponse {
    const clean = input.path.replaceAll("\\", "/").replace(/^\/+/, "")
    const classified = classifyGenomeAssetPath(clean)
    const projectID = input.scope === "project" ? (input.projectID ?? currentProjectID()) : null
    const identity = GenomeTreeCache.getPointerSync(input.scope, projectID)
    if (!identity) throw new RsiDomainError("project_not_found")
    const { pin, globalTree, projectTree } = layersFor({ projectID, ignoreAmbientPin: true })
    const resolved = resolveText(clean, { projectID, pin })
    const scopeTree = input.scope === "project" ? projectTree : globalTree
    const baseCommit = input.scope === "project" ? pin.projectCommit : pin.globalCommit
    if (baseCommit !== identity.activeCommit) throw new RsiDomainError("genome_conflict")
    return RsiAssetContentResponseSchema.parse({
      scope: input.scope,
      projectID,
      deployment: identity.deployment,
      baseCommit,
      path: clean,
      kind: classified.kind,
      tier: classified.tier,
      effectiveSource: resolved.source,
      overriddenInScope: scopeTree.has(clean),
      content: resolved.content,
      factoryContent: GenomeTreeCache.factoryContent(clean),
    })
  }
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}
