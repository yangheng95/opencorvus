import { AsyncLocalStorage } from "node:async_hooks"
import { reservedCoreToolIDs } from "@/agent/tool-pool-data"
import { PackageDefinition } from "@/skill/definition"
import {
  hookIdentity,
  isBlockingOrExecutable,
  type DeclarativeHookEvent,
  type DeclarativeHooksConfig,
} from "@/hooks/matcher"
import { InvariantVerifier, type ResolvedHook } from "./invariant-verifier"
import { createHash } from "node:crypto"
import { ConfigMarkdown } from "@/config/markdown"
import { ProjectInstanceContext, ProjectReplayContext } from "@/project/instance-context"
import { FactoryGenomeAssets } from "./factory-assets"
import {
  extractExpertSquadPathParts,
  validateGenomeExpertSquadBundle,
  type ResolvedGenomeExpertSquad,
} from "./expert-squad-genome"
import { GenomeTreeCache, type SessionGenomePin } from "./tree-cache"
import {
  GenomeRuntimeFault,
  GenomeRepositoryCorruptError,
  GenomeMetaPolicySchema,
  GenomePolicyPatchSchema,
  RsiDomainError,
  GenomeMicroToolSpecSchema,
  RsiAssetContentResponseSchema,
  RsiAssetFileEntrySchema,
  RsiAssetInventoryCountsSchema,
  RsiExpertSquadItemSchema,
  classifyGenomeAssetPath,
  normalizeModelFamily,
  modelFamilies,
  rsiScopeKey,
  type GenomeMetaPolicy,
  type GenomeMicroToolSpec,
  type RsiAssetContentResponse,
  type RsiAssetFileEntry,
  type RsiAssetInventoryCounts,
  type RsiExpertSquadItem,
  type RsiScope,
} from "./types"

export type { ResolvedGenomeExpertSquad } from "./expert-squad-genome"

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
  readonly requiredTools: string[]
  readonly bundleKey: string
}

export namespace EffectiveGenome {
  function currentProjectID(): string | null {
    try {
      const instance = ProjectInstanceContext.tryUse()
      return instance?.project?.id ?? null
    } catch {
      return null
    }
  }

  type Tree = ReadonlyMap<string, string>
  type Source = "global" | "project" | "model_slice" | "factory"
  type Options = {
    pin?: SessionGenomePin
    sessionID?: string
    projectID?: string | null
    modelID?: string | null
    apiModelID?: string | null
    providerID?: string | null
    catalogFamily?: string | null
    ignoreAmbientPin?: boolean
  }
  export type Compiled = ReturnType<typeof compile>
  const ephemeral = new AsyncLocalStorage<Compiled>()
  const pinned = new WeakMap<SessionGenomePin, Compiled>()
  export function provide<T>(genome: Compiled, fn: () => T): T {
    return ephemeral.run(genome, () => GenomeTreeCache.providePin(genome.identity, fn))
  }
  export function compile(globalTree: Tree, projectTree: Tree, pin: SessionGenomePin) {
    const files = new Map(Object.entries(FactoryGenomeAssets.at(pin.factoryRevision)))
    const sources = new Map<string, Source>([...files.keys()].map((key) => [key, "factory"]))
    let policy = GenomeMetaPolicySchema.parse(JSON.parse(files.get("meta/policy.json")!))
    const policySources = new Map<string, Source>(Object.keys(policy).map((key) => [key, "factory"]))
    const hooks = new Map<string, ResolvedHook>()
    const skills = new Map<string, ResolvedGenomeSkill>()
    const merged = new Map<string, ResolvedGenomeMicroTool>()
    const expertSquads = new Map<string, ResolvedGenomeExpertSquad>()
    function put(key: string, content: string, source: Source) {
      files.set(key, content)
      sources.set(key, source)
    }
    function layer(tree: Tree, source: "global" | "project") {
      const localHooks = new Set<string>()
      const slices = new Map<string, string>()
      const bundles = new Set<string>()
      const squadBundles = new Set<string>()
      for (const [key, content] of tree) {
        if (key === "genome.json") continue
        classifyGenomeAssetPath(key)
        if (key.startsWith("overrides/")) {
          const match = /^overrides\/models\/([a-z0-9_-]+)\/(prompts\/.+)$/.exec(key)
          if (!match || !modelFamilies.some((f) => f === match[1])) throw new RsiDomainError("invalid_genome")
          if (match[1] === pin.modelFamily) slices.set(match[2]!, content)
          continue
        }
        if (key === "meta/policy.json") {
          try {
            const patch = GenomePolicyPatchSchema.parse(JSON.parse(content))
            for (const field of Object.keys(patch)) if (field !== "schema_version") policySources.set(field, source)
            policy = GenomeMetaPolicySchema.parse({ ...policy, ...patch })
            put(key, JSON.stringify(policy, null, 2) + "\n", source)
          } catch {
            throw new RsiDomainError("invalid_meta_policy")
          }
          continue
        }
        if (key === "hooks/hooks.json") {
          const config = InvariantVerifier.parseHooks(content)
          for (const event of Object.keys(config.hooks) as DeclarativeHookEvent[]) {
            for (const entry of config.hooks[event]!) {
              const id = hookIdentity(event, entry)
              if (localHooks.has(id)) throw new RsiDomainError("duplicate_hook_identity", {}, id)
              localHooks.add(id)
              hooks.set(id, { event, id, entry, source })
            }
          }
          put(key, JSON.stringify(hookConfig([...hooks.values()])), source)
          continue
        }
        if (key.startsWith("skills/")) {
          const dir = "skills/" + key.split("/")[1] + "/"
          if (!tree.has(dir + "SKILL.md")) throw new RsiDomainError("invalid_genome")
          if (!bundles.has(dir)) {
            bundles.add(dir)
            for (const old of files.keys())
              if (old.startsWith(dir)) {
                files.delete(old)
                sources.delete(old)
              }
          }
        }
        if (key.startsWith("expert-squads/")) {
          const parts = extractExpertSquadPathParts(key)
          if (!parts) throw new RsiDomainError("invalid_genome")
          const dir = `expert-squads/${parts.squadID}/`
          if (!tree.has(`${dir}expert-squad.jsonc`)) throw new RsiDomainError("invalid_genome")
          if (!squadBundles.has(dir)) {
            squadBundles.add(dir)
            for (const old of files.keys())
              if (old.startsWith(dir)) {
                files.delete(old)
                sources.delete(old)
              }
          }
        }
        if (key.startsWith("micro-tools/")) {
          const base = key.replace(/\.(ts|json)$/, "")
          if (!tree.has(base + ".ts") || !tree.has(base + ".json")) throw new RsiDomainError("invalid_genome")
        }
        put(key, content, source)
      }
      for (const [key, value] of slices) put(key, value, source === "project" ? "project" : "model_slice")
      collectTools(tree, source)
      collectSkills(tree, source)
      collectExpertSquads(tree, source)
    }
    const collectTools = (tree: ReadonlyMap<string, string>, source: "global" | "project") => {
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

    const collectSkills = (tree: ReadonlyMap<string, string>, source: "global" | "project") => {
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
          const def = PackageDefinition.parse(md.data)
          if (def.name !== name) throw new Error("Skill bundle identity mismatch")
          const bundleKey = createHash("sha256")
            .update(
              JSON.stringify({
                source,
                name,
                skill: entry.skillMd,
                files: Object.entries(entry.files).sort(([a], [b]) => a.localeCompare(b)),
              }),
            )
            .digest("hex")
          skills.set(name, {
            name,
            requiredTools: def.required_tools,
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

    const collectExpertSquads = (tree: ReadonlyMap<string, string>, source: "global" | "project") => {
      const grouped = new Map<string, Record<string, string>>()
      for (const [key, content] of tree.entries()) {
        if (!key.startsWith("expert-squads/")) continue
        const parts = extractExpertSquadPathParts(key)
        if (!parts) continue
        let bucket = grouped.get(parts.squadID)
        if (!bucket) {
          bucket = {}
          grouped.set(parts.squadID, bucket)
        }
        bucket[parts.relativePath] = content
      }
      for (const [squadID, bundleFiles] of grouped.entries()) {
        try {
          const resolved = validateGenomeExpertSquadBundle({ squadID, source, files: bundleFiles })
          expertSquads.set(squadID, resolved)
        } catch {
          throw new GenomeRuntimeFault(
            source === "project" ? "project:" + pin.projectID : "global",
            "contract",
            `expert-squads/${squadID}/expert-squad.jsonc`,
            squadID,
          )
        }
      }
    }

    layer(globalTree, "global")
    layer(projectTree, "project")
    const scopeKeyFor = (source: "global" | "project") =>
      source === "project" && pin.projectID ? "project:" + pin.projectID : "global"
    const toolCatalog = new Set(reservedCoreToolIDs())
    for (const [id, entry] of merged.entries()) {
      if (toolCatalog.has(id)) throw new RsiDomainError("invalid_genome", { scopeKey: scopeKeyFor(entry.source) })
      toolCatalog.add(id)
    }
    const dependencies = InvariantVerifier.dependencies(
      toolCatalog,
      [...skills.values()].map((skill) => ({ ...skill, scopeKey: scopeKeyFor(skill.source) })),
      [...hooks.values()].map((hook) => ({ ...hook, scopeKey: scopeKeyFor(hook.source) })),
    )
    return {
      identity: pin,
      globalTree,
      projectTree,
      files,
      sources,
      skills,
      microTools: merged,
      expertSquads,
      hooks: [...hooks.values()],
      policy,
      policySources,
      toolCatalog,
      dependencies,
    }
  }
  function hookConfig(entries: ResolvedHook[]): DeclarativeHooksConfig {
    const hooks: DeclarativeHooksConfig["hooks"] = {}
    for (const { event, entry } of entries) (hooks[event] ??= []).push(entry)
    return { hooks }
  }
  function resolvePin(pin: SessionGenomePin) {
    try {
      return compile(
        GenomeTreeCache.readTreeSync({ scope: "global", commitSha: pin.globalCommit }),
        GenomeTreeCache.readTreeSync({ scope: "project", projectID: pin.projectID, commitSha: pin.projectCommit }),
        pin,
      )
    } catch (error) {
      if (error instanceof GenomeRepositoryCorruptError) {
        const global = error.scopeKey === "global"
        const activationID = global ? pin.globalActivationID : pin.projectActivationID
        const commit = global ? pin.globalCommit : pin.projectCommit
        if (activationID) GenomeTreeCache.reportIntegrityFault(error.scopeKey, activationID, commit)
      }
      throw error
    }
  }
  export function current(options: Options = {}): Compiled {
    const replay = ephemeral.getStore()
    const owner = ProjectReplayContext.current()
    if (owner && replay?.identity.replayRunID !== owner.runID) throw new RsiDomainError("evaluation_incomplete")
    if (owner && replay && !options.ignoreAmbientPin) return replay
    const ambient = options.ignoreAmbientPin ? undefined : GenomeTreeCache.currentPin()
    const projectID = options.projectID === undefined ? currentProjectID() : options.projectID
    if (GenomeTreeCache.isFactoryMode()) {
      return compile(new Map(), new Map(), {
        projectID,
        globalCommit: "factory",
        projectCommit: "factory",
        modelFamily: normalizeModelFamily(options.catalogFamily),
        factoryRevision: FactoryGenomeAssets.revision(),
      })
    }
    let pin = options.pin
    if (!pin && !options.sessionID && ambient &&
        (ambient.projectID === projectID || (options.projectID === undefined && !projectID)))
      pin = ambient
    if (!pin && options.sessionID) {
      const provider = GenomeTreeCache.getSessionPinProvider()
      if (!provider) throw new RsiDomainError("genome_corrupt")
      pin = provider.ensureSessionPin(options)
    }
    if (!pin) {
      const global = GenomeTreeCache.getDeploymentSync("global")?.deployment
      const project = projectID ? GenomeTreeCache.getDeploymentSync("project", projectID)?.deployment : undefined
      pin = {
        projectID,
        globalCommit: global?.commitSha ?? "factory",
        projectCommit: project?.commitSha ?? "factory",
        globalActivationID: global?.activationID,
        projectActivationID: project?.activationID,
        modelFamily: normalizeModelFamily(options.catalogFamily),
        factoryRevision: FactoryGenomeAssets.revision(),
      }
    }
    if (pin.replayRunID) throw new RsiDomainError("evaluation_incomplete")
    const cached = pinned.get(pin)
    if (cached) return cached
    const result = resolvePin(pin)
    pinned.set(pin, result)
    return result
  }
  export function ablate(genome: Compiled, name: string, scope: RsiScope) {
    const skill = genome.skills.get(name)
    if (!skill || skill.source !== scope) throw new RsiDomainError("invalid_request")
    const tree = new Map(scope === "project" ? genome.projectTree : genome.globalTree)
    const owner = "skills/" + name
    const removals = new Set(
      skill.requiredTools.filter(
        (tool) =>
          genome.microTools.get(tool)?.source === scope &&
          !genome.dependencies.some(
            (edge) => edge.from.startsWith("skills/") && edge.from !== owner && edge.to === tool,
          ),
      ),
    )
    for (const path of tree.keys())
      if (
        path.startsWith(owner + "/") ||
        (path.startsWith("micro-tools/") && removals.has(path.slice(12).split(".")[0]!))
      )
        tree.delete(path)
    const hooks = genome.hooks.filter((h) => h.source === scope)
    let changed = false
    const keep = hooks.flatMap((hook) => {
      const targets = genome.dependencies.filter((d) => d.from === "hooks/" + hook.id)
      if (!targets.some((target) => removals.has(target.to))) return [hook]
      changed = true
      if (targets.every((target) => removals.has(target.to))) return []
      // Preserve broad matchers and the surviving alternatives of a literal list.
      const matcher = hook.entry.matcher
      if (!matcher || matcher.trim().startsWith("/")) return [hook]
      const remaining = matcher.split("|").filter((part) => !removals.has(part.trim()))
      return [{ ...hook, entry: { ...hook.entry, matcher: remaining.join("|") } }]
    })
    if (changed) tree.set("hooks/hooks.json", JSON.stringify(hookConfig(keep)))
    return { tree, bundleOID: skill.bundleKey }
  }
  export function resolveText(path: string, options?: Options) {
    const genome = current(options)
    const content = genome.files.get(path)
    if (content === undefined) throw new RsiDomainError("invalid_genome", {}, path)
    return { content, source: genome.sources.get(path)! }
  }
  export function resolvePrompt(path: string, options?: Options) {
    return resolveText(path, options).content
  }
  export function resolveToolDescription(id: string, description: string, options?: Options) {
    const path = FactoryGenomeAssets.toolPromptPath(id) ?? "prompts/tools/" + id + ".txt"
    const genome = current(options)
    return genome.sources.get(path) && genome.sources.get(path) !== "factory" ? genome.files.get(path)! : description
  }
  export function resolveMetaPolicy(options?: Options): GenomeMetaPolicy {
    return current(options).policy
  }
  export function resolveHooksJson(options: Options) {
    const { hooks } = current(options)
    return {
      global: hookConfig(hooks.filter((h) => h.source === "global")),
      project: hookConfig(hooks.filter((h) => h.source === "project")),
    }
  }
  export function resolveSkills(options?: Options) {
    return [...current(options).skills.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  export function resolveMicroTools(options?: Options) {
    return [...current(options).microTools.values()].sort((a, b) => a.spec.id.localeCompare(b.spec.id))
  }
  export function resolveExpertSquads(options?: Options): ResolvedGenomeExpertSquad[] {
    return [...current(options).expertSquads.values()].sort((a, b) => a.id.localeCompare(b.id))
  }
  export function listExpertSquadItems(options?: { scope: RsiScope; projectID?: string | null }): RsiExpertSquadItem[] {
    const scope = options?.scope ?? "global"
    const projectID = scope === "project" ? (options?.projectID ?? currentProjectID()) : null
    const genome = current({ projectID, ignoreAmbientPin: true })
    const items: RsiExpertSquadItem[] = []
    for (const squad of [...genome.expertSquads.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      if (scope === "global" && squad.source !== "global") continue
      const itemScope = squad.source
      const itemProjectID = itemScope === "project" ? projectID : null
      const scopeKey = rsiScopeKey(itemScope, itemProjectID)
      const manifest = squad.manifest
      const agents = Object.entries(manifest.capability_projection.agents)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, projection]) => ({
          id,
          label: projection.label,
          ...(projection.description ? { description: projection.description } : {}),
          baseRole: projection.base_role,
          hasPrompt: Boolean(projection.prompt),
          capabilityRefCount: projection.capability_refs.length,
        }))
      const workflows = Object.entries(manifest.capability_projection.virtual_workflows ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, wf]) => ({
          id,
          label: wf.label,
          description: wf.description,
          ...(wf.strategy ? { strategy: wf.strategy } : {}),
          nodeCount: Object.keys(wf.nodes).length,
        }))
      const publisherCount = Object.values(manifest.artifact_publishers ?? {}).filter((ref) => ref !== null).length
      items.push(
        RsiExpertSquadItemSchema.parse({
          scopeKey,
          scope: itemScope,
          projectID: itemProjectID,
          id: squad.id,
          namespace: squad.namespace,
          name: manifest.name ?? manifest.label,
          label: manifest.label,
          ...(manifest.description ? { description: manifest.description } : {}),
          version: manifest.version,
          productPillars: [...manifest.product_pillars],
          ...(manifest.system_role ? { systemRole: manifest.system_role } : {}),
          selectorSummary: manifest.selector.summary,
          selectionGuidance: manifest.selector.selection_guidance,
          agentCount: agents.length,
          agents,
          workflowCount: workflows.length,
          workflows,
          capabilitySetCount: Object.keys(manifest.capability_sets).length,
          configurationFieldCount: manifest.configuration?.fields.length ?? 0,
          artifactPublisherCount: publisherCount,
          skillCount: squad.skillRefs.length,
          toolCount: squad.toolRefs.length,
          mcpCount: squad.mcpServerRefs.length,
          fileCount: squad.fileCount,
          totalBytes: squad.totalBytes,
          tier: squad.tier,
          packageDigest: squad.packageDigest,
          files: Object.keys(squad.files)
            .map((rel) => `expert-squads/${squad.id}/${rel}`)
            .sort(),
        }),
      )
    }
    return items
  }
  export function computeInventory(tree: ReadonlyMap<string, string>): RsiAssetInventoryCounts {
    let prompts = 0
    let skills = 0
    let microTools = 0
    let hooks = 0
    let meta = 0
    let expertSquads = 0
    let totalBytes = 0

    for (const [key, content] of tree.entries()) {
      if (key === "genome.json") continue
      totalBytes += Buffer.byteLength(content, "utf8")
      if (key.startsWith("prompts/") || key.startsWith("overrides/models/")) prompts++
      else if (key.startsWith("skills/") && key.endsWith("/SKILL.md")) skills++
      else if (key.startsWith("micro-tools/") && key.endsWith(".json")) microTools++
      else if (key === "hooks/hooks.json") hooks++
      else if (key.startsWith("meta/")) meta++
      else if (key.startsWith("expert-squads/") && key.endsWith("/expert-squad.jsonc")) expertSquads++
    }

    return RsiAssetInventoryCountsSchema.parse({
      prompts,
      skills,
      microTools,
      hooks,
      meta,
      expertSquads,
      totalBytes,
    })
  }

  function describe(genome: Compiled, key: string) {
    const tool = key.startsWith("micro-tools/") ? genome.microTools.get(key.slice(12).split(".")[0]!) : undefined
    const squadID = key.startsWith("expert-squads/") ? key.slice("expert-squads/".length).split("/")[0] : undefined
    const squad = squadID ? genome.expertSquads.get(squadID) : undefined
    return classifyGenomeAssetPath(key, {
      microToolReadonly: tool?.spec.readonly,
      hookHasExecutableCommand: genome.hooks.some((h) => isBlockingOrExecutable(h.entry)),
      expertSquadHighRisk: squad?.tier === 4,
    })
  }
  export function listEffectiveAssetFiles(options?: {
    scope: RsiScope
    projectID?: string | null
    includeBuiltinToolPrompts?: boolean
  }): RsiAssetFileEntry[] {
    const scope = options?.scope ?? "global"
    const projectID = scope === "project" ? (options?.projectID ?? currentProjectID()) : null
    const includeBuiltinToolPrompts =
      options?.includeBuiltinToolPrompts ?? GenomeTreeCache.getDeploymentSync(scope, projectID)?.allowBuiltinToolEvolution ?? false
    const genome = current({ projectID, ignoreAmbientPin: true })
    const { globalTree, projectTree } = genome
    const scopeTree = scope === "project" ? projectTree : globalTree
    const allPaths = genome.files.keys()
    const entries: RsiAssetFileEntry[] = []
    for (const key of [...allPaths].sort()) {
      if (!includeBuiltinToolPrompts && FactoryGenomeAssets.isBuiltinToolPromptPath(key) && !scopeTree.has(key)) {
        continue
      }
      const classified = describe(genome, key)
      const resolved = { source: genome.sources.get(key), content: genome.files.get(key)! }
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
    }
    return entries
  }

  export function readAssetContent(input: {
    scope: RsiScope
    path: string
    projectID?: string | null
  }): RsiAssetContentResponse {
    const clean = input.path
    if (
      clean === "genome.json" ||
      /[\0\r\n]/.test(clean) ||
      clean.includes("\\") ||
      clean.startsWith("/") ||
      clean.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      throw new RsiDomainError("invalid_genome", { affectedAssets: [clean] })
    }
    const projectID = input.scope === "project" ? (input.projectID ?? currentProjectID()) : null
    const identity = GenomeTreeCache.getDeploymentSync(input.scope, projectID)
    if (!identity) throw new RsiDomainError("project_not_found")
    const genome = current({ projectID, ignoreAmbientPin: true })
    const { identity: pin, globalTree, projectTree } = genome
    const content = genome.files.get(clean)
    if (content === undefined) throw new RsiDomainError("invalid_genome", { affectedAssets: [clean] })
    const classified = describe(genome, clean)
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
      effectiveSource: genome.sources.get(clean),
      overriddenInScope: scopeTree.has(clean),
      content,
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
