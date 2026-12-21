import { canonicalWireSha256 } from "@/util/canonical-digest"
import { createHash } from "node:crypto"
import os from "os"
import { asSchema, jsonSchema, type Instructions, type SystemModelMessage, type Tool as AITool } from "ai"
import z from "zod"
import { Instance } from "../project/instance"
import { ProjectInstanceContext, ProjectReplayContext } from "../project/instance-context"
import { createInstanceState } from "../project/instance-state"
import { MemoryInjection } from "@/memory/injection"
import { InstructionPrompt } from "./instruction"
import { Database } from "@/storage/db"
import { SessionEventLog } from "./event-log"
import { SessionRuntimeContext } from "./runtime-context"
import { Project } from "../project/project"
import { Shell } from "@/shell/shell"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { resolveCoreHeader } from "@/config/prompt-resolution"
import { RsiBudgetLedger } from "@/rsi/budget-ledger"
import { replayMemorySource } from "@/rsi/replay-memory"
import { RsiDomainError } from "@/rsi/types"
import { ensureSessionGenomePin } from "@/rsi/session-pin"
import type { ResolvedSkillSurface } from "@/skill/surface"

import type { Provider } from "@/provider/provider"

function platformName(): string {
  switch (process.platform) {
    case "win32":
      return "Windows"
    case "darwin":
      return "macOS"
    case "linux":
      return "Linux"
    default:
      return process.platform
  }
}

function displayServer(): string | undefined {
  if (process.platform !== "linux") return undefined
  if (process.env.WAYLAND_DISPLAY) return process.env.DISPLAY ? "Wayland (XWayland available)" : "Wayland"
  if (process.env.DISPLAY) return "X11"
  return "headless"
}

export namespace SystemPrompt {
  const MAX_SESSION_ENV_SNAPSHOTS = 256
  const sessionEnvironmentState = createInstanceState(
    () => new Map<string, string>(),
    async (snapshots) => {
      snapshots.clear()
    },
    "session-system-environment",
  )
  export interface ActivePrefixSnapshot {
    readonly providerID: string
    readonly modelID: string
    readonly system0: string
    /** The fork has historical evidence, but has not sent this prefix itself. */
    readonly inherited?: boolean
    /** Wire-only tool definitions (without `.execute` closures) matching the live turn Byte-0 prefix. */
    readonly tools: Record<string, AITool>
    readonly projectMemoryRange?: {
      readonly key: string
      readonly start: number
      readonly length: number
    }
  }

  export const ACTIVE_PREFIX_CONTROL_KIND = "active_prefix_snapshot" as const

  export type ProjectMemorySource = { key: string; text: string | null }

  // Index only the exact injected section in the admitted prefix. Persisting
  // a second copy would let compaction and a reopened turn disagree.
  const memoryRange = z.object({
    version: z.literal(1),
    key: z.string(),
    start: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
  })

  function locateMemory(system0: string, source?: ProjectMemorySource) {
    if (!source) return
    const text = source.text ?? ""
    const start = system0.indexOf(text)
    if (start < 0 || (text && system0.lastIndexOf(text) !== start)) return
    return { version: 1, key: source.key, start, length: text.length }
  }

  export function projectMemoryWindow(input: { sessionID: string; projectID: string; config: Config.Info }) {
    const { sessionID, projectID, config } = input
    const policy = config.experimental?.memory
    const owner = ProjectReplayContext.current()
    if (policy?.enabled === false || policy?.auto_inject === false) {
      if (owner && replayMemorySource(owner.runID, sessionID, projectID))
        throw new RsiDomainError("workspace_unreproducible")
      return
    }
    const checkpoint = SessionEventLog.latestSeq(sessionID, "compaction_checkpoint")
    const windowKey = (session: string, project: string, seq: number) => JSON.stringify([
      session, project, seq, policy?.token_budget ?? null,
      MemoryInjection.globalInjectionBudget(config),
    ])
    const key = windowKey(sessionID, projectID, checkpoint)
    const contextOnlyKey = `context-only:${key}`
    return {
      key,
      contextOnlyKey,
      allowsCompaction(recordedKey: string) {
        return recordedKey === key || recordedKey === contextOnlyKey
      },
      read() {
        const source = owner && replayMemorySource(owner.runID, sessionID, projectID)
        const prefix = source ? source.prefix : latestPrefixPayload(sessionID, ["tools"])
        const expected = source ? windowKey(source.sessionID, source.projectID, 0) : key
        const range = memoryRange.safeParse(prefix?.project_memory_range).data
        if (!range || range.key !== expected || typeof prefix?.system0 !== "string" ||
            range.start + range.length > prefix.system0.length) {
          if (source) throw new RsiDomainError("workspace_unreproducible")
          return
        }
        const end = range.start + range.length
        return range.length ? prefix.system0.slice(range.start, end) : null
      },
    }
  }

  type PersistedWireToolDefinition = {
    readonly name: string
    readonly description?: string
    readonly inputSchema: Record<string, unknown>
    readonly strict?: boolean
  }

  function serializeWireTools(tools: Record<string, AITool>): PersistedWireToolDefinition[] {
    const serialized: PersistedWireToolDefinition[] = []
    for (const [name, tool] of Object.entries(tools)) {
      if (!tool || typeof tool !== "object") continue
      const rawSchema = (tool as { inputSchema?: unknown }).inputSchema
      if (rawSchema === undefined || rawSchema === null) continue
      const resolvedSchema = asSchema(rawSchema as never).jsonSchema
      const inputSchema =
        resolvedSchema && typeof resolvedSchema === "object"
          ? (JSON.parse(JSON.stringify(resolvedSchema)) as Record<string, unknown>)
          : { type: "object", properties: {} }
      serialized.push({
        name,
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        inputSchema,
        ...(typeof tool.strict === "boolean" ? { strict: tool.strict } : {}),
      })
    }
    return serialized
  }

  function deserializeWireTools(entries: unknown): Record<string, AITool> {
    const tools: Record<string, AITool> = {}
    if (!Array.isArray(entries)) return tools
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue
      const record = entry as Record<string, unknown>
      if (typeof record.name !== "string" || !record.name) continue
      const rawSchema =
        record.inputSchema && typeof record.inputSchema === "object" && !Array.isArray(record.inputSchema)
          ? (record.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} }
      tools[record.name] = {
        ...(typeof record.description === "string" ? { description: record.description } : {}),
        inputSchema: jsonSchema(rawSchema as never),
        ...(typeof record.strict === "boolean" ? { strict: record.strict } : {}),
      } as AITool
    }
    return tools
  }

  function activePrefixDigest(
    snapshot: Pick<ActivePrefixSnapshot, "providerID" | "modelID" | "system0">,
    serializedTools: readonly PersistedWireToolDefinition[],
  ): string {
    return createHash("sha256")
      .update(
        JSON.stringify({
          providerID: snapshot.providerID,
          modelID: snapshot.modelID,
          system0: snapshot.system0,
          tools: serializedTools,
        }),
      )
      .digest("hex")
  }

  function latestPrefixPayload(sessionID: string, omitPayloadFields?: readonly string[]) {
    return SessionEventLog.listAfterLatestKind(sessionID, {
      checkpointKind: "compaction_checkpoint",
      kinds: ["session_control"],
      controlKind: ACTIVE_PREFIX_CONTROL_KIND,
      omitPayloadFields,
      newestFirst: true,
      limit: 1,
    })[0]?.payload
  }

  export function recordActivePrefix(sessionID: string, snapshot: ActivePrefixSnapshot, memory?: ProjectMemorySource): void {
    const tools = serializeWireTools(snapshot.tools)
    const digest = activePrefixDigest(snapshot, tools)
    const range = locateMemory(snapshot.system0, memory)
    // A peer can replace the prefix or publish a checkpoint between two steps.
    Database.immediateTransaction((db) => {
      const previous = latestPrefixPayload(sessionID, ["system0", "tools"])
      if (previous?.digest === digest && !previous.inherited_from_session_id &&
        JSON.stringify(previous.project_memory_range) === JSON.stringify(range)) return
      SessionEventLog.appendInTransaction(db, {
        sessionID,
        kind: "session_control",
        refID: `active-prefix:${digest.slice(0, 16)}`,
        payload: {
          control_kind: ACTIVE_PREFIX_CONTROL_KIND,
          digest,
          provider_id: snapshot.providerID,
          model_id: snapshot.modelID,
          system0: snapshot.system0,
          ...(range && { project_memory_range: range }),
          tools,
        },
      })
    })
  }

  export function activePrefix(sessionID: string): ActivePrefixSnapshot | undefined {
    const payload = latestPrefixPayload(sessionID)
    if (!payload || typeof payload.provider_id !== "string" || typeof payload.model_id !== "string" ||
        typeof payload.system0 !== "string") return undefined
    const range = memoryRange.safeParse(payload.project_memory_range).data
    return {
      providerID: payload.provider_id,
      modelID: payload.model_id,
      system0: payload.system0,
      ...(payload.inherited_from_session_id ? { inherited: true } : {}),
      tools: deserializeWireTools(payload.tools),
      ...(range ? { projectMemoryRange: range } : {}),
    }
  }

  export function clearSession(sessionID: string) {
    const prefix = `${sessionID}\0`
    for (const { state: snapshots } of sessionEnvironmentState.inspectAll()) {
      for (const key of Array.from(snapshots.keys())) {
        if (key.startsWith(prefix)) snapshots.delete(key)
      }
    }
    MemoryInjection.clearSession(sessionID)
    InstructionPrompt.clearSession(sessionID)
  }

  export function requestLanguage(): string {
    return [
      "## Response Language",
      "",
      "Reply in the language of the request's authored instructions (or explicitly requested language); ignore quoted code, paths, identifiers, and runtime scaffolding.",
    ].join("\n")
  }

  function promptConfig(sessionID?: string) {
    return ProjectInstanceContext.tryUse()
      ? EffectiveConfig.effective(sessionID ? { sessionID } : undefined)
      : Config.getGlobal()
  }

  /** Resolve the core system prompt string, respecting config.prompt.core_header override and active Harness Genome. */
  export async function instructions(): Promise<string> {
    return resolveCoreHeader(await promptConfig()).effective_prompt
  }

  export async function provider(model: Provider.Model, opts?: { sessionID?: string }) {
    const config = await promptConfig(opts?.sessionID)
    const pin = opts?.sessionID
      ? ensureSessionGenomePin({
          sessionID: opts.sessionID,
          providerID: model.providerID,
          modelID: model.id,
          apiModelID: model.api.id,
          catalogFamily: model.family,
          configRevision: canonicalWireSha256("rsi-config", config),
        })
      : undefined
    return [
      resolveCoreHeader(config, {
        sessionID: opts?.sessionID,
        providerID: model.providerID,
        modelID: model.id,
        apiModelID: model.api.id,
        catalogFamily: model.family,
        pin,
      }).effective_prompt,
    ]
  }

  export function replayStepInstructions(sessionID: string, instructions: Instructions | undefined) {
    const budget = RsiBudgetLedger.replayStepBudgetForSession(sessionID)
    if (!budget) return
    const seconds = Math.max(0, Math.floor((budget.deadlineMs - Date.now()) / 1000))
    const available = Math.max(0, budget.limit - budget.used)
    const content = [
      `Shared replay budget: ${available} of ${budget.limit} model calls remaining including this request. At most ${Math.max(0, available - 1)} further calls after this response.`,
      "This root session, all its workers, retries and later wakes spend the same allowance. A worker's max_steps only caps its share.",
      "Independent tool calls can share one response. Reading results and giving a final answer costs another call. Leave time for verification, handoff and final acceptance.",
      `Time remaining for the entire replay across all sessions and tasks: ${seconds} seconds.`,
    ].join(" ")
    const blocks: SystemModelMessage[] = []
    if (typeof instructions === "string") blocks.push({ role: "system", content: instructions })
    else if (instructions) blocks.push(...(Array.isArray(instructions) ? instructions : [instructions]))
    blocks.push({ role: "system", content })
    return blocks
  }

  export async function environment(model: Provider.Model, opts?: { sessionID?: string; config?: Config.Info }) {
    const { shell } = Shell.forTool(Instance.directory, opts?.config ?? (await EffectiveConfig.effective()))
    const cacheKey = opts?.sessionID ? `${opts.sessionID}\0${model.providerID}/${model.api.id}\0${shell}` : undefined
    if (cacheKey) {
      const snapshots = sessionEnvironmentState()
      const existing = snapshots.get(cacheKey)
      if (existing) {
        // Refresh LRU position so active long-lived sessions keep their stable system[0] prefix.
        snapshots.delete(cacheKey)
        snapshots.set(cacheKey, existing)
        return [existing]
      }
    }

    const platform = platformName()
    const arch = process.arch
    const hostname = os.hostname()
    const display = displayServer()
    const replay = ProjectReplayContext.current()

    const rendered = [
      `You are powered by the model named ${model.api.id}. The exact model ID is ${model.providerID}/${model.api.id}`,
      `Here is some useful information about the environment you are running in:`,
      `<env>`,
      `  Working directory: ${Instance.directory}`,
      `  Workspace root folder: ${Instance.worktree}`,
      ...(replay ? [
        "  Isolated workspace: HEAD is the frozen input snapshot, with no source history. Edits are collected directly from the working tree. Git metadata is read-only. Network access and host escalation are unavailable, including for retries.",
      ] : []),
      `  Is directory a git repo: ${Project.isGitRepo(Instance.directory) ? "yes" : "no"}`,
      `  Platform: ${platform} (${arch})`,
      `  Hostname: ${hostname}`,
      `  Shell: ${shell}`,
      ...(display ? [`  Display-Server: ${display}`] : []),
      `</env>`,
    ].join("\n")

    if (cacheKey) {
      const snapshots = sessionEnvironmentState()
      snapshots.set(cacheKey, rendered)
      if (snapshots.size > MAX_SESSION_ENV_SNAPSHOTS) {
        const oldest = snapshots.keys().next().value
        if (oldest !== undefined) snapshots.delete(oldest)
      }
    }

    return [rendered]
  }

  function renderSkillSection(
    surface: ResolvedSkillSurface,
    compatible: readonly SessionRuntimeContext.SkillCatalogSnapshotEntry[],
  ): string | undefined {
    if (!surface.tool_available) return
    const mission = surface.family === "mission"
    const toolID = surface.tool_id
    const directive = mission ? "mission" : "skill"
    const label = mission ? "Mission Skill" : "Skill"
    const skillRows =
      compatible.length === 0
        ? ["- none: No enabled skills are currently mounted for this agent in this turn."]
        : compatible.map((s) => `- ${s.name}: ${s.description}`)

    return [
      `## ${label} Policy`,
      "",
      mission
        ? "Mounted Mission Skills coordinate Mission-owned work across fixed-profile Tasks. Inspect `<available_skills>` before planning."
        : "Inspect `<available_skills>` before planning or tool use. For optional Skills, identify the specific decision or operation missing from the available context. When a Skill lists request cues, the user's request must express one of those intents and need the procedure in its scope. Shared subject matter, timing or output format alone is insufficient. Saving, copying or moving unchanged bytes is ordinary file handling, even for a named format. Format Skills apply when working on the contents.",
      `Reuse successful \`${toolID}\` results across follow-ups for the same currently mounted ${label}. Follow the instructions and supporting passages still in context. Before work, load missing or changed material by exact \`name\` and optional \`file\`. Use \`query\` for unknown names. Never pass Skill cache paths to \`read\`.`,
      `For each new user directive \`@${directive}("<exact-name>")\`, you must call \`${toolID}\` with that exact name ${
        mission
          ? "before planning, writing Mission state, or creating a child Task"
          : "before planning, delegation, or execution"
      } even if an earlier result is visible.`,
      "",
      "<available_skills>",
      ...skillRows,
      "</available_skills>",
    ].join("\n")
  }

  /** Preparing a request only reads the current window. The first accepted reply freezes its catalog. */
  export function sessionSkills({ sessionID, surface }: { sessionID: string; surface: ResolvedSkillSurface }) {
    const currentEntries = SessionRuntimeContext.normalizeSkillCatalogEntries(
      surface.tool_available ? surface.skills.filter((skill) => skill.enabled) : [],
    )
    const { agent, tool_id: toolID, tool_available: toolAvailable } = surface
    const baseline = SessionRuntimeContext.loadSkillSurfaceBaseline(sessionID, agent, toolID)
    if (baseline) {
      return { stable: baseline.stableSection, baselineEntries: baseline.baselineEntries, currentEntries, toolAvailable }
    }
    const stable = renderSkillSection(surface, currentEntries)
    return {
      stable,
      baselineEntries: currentEntries,
      currentEntries,
      toolAvailable,
      commitBaseline: (db: Database.TxOrDb) => SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
        sessionID, agent, toolID, stableSection: stable, baselineEntries: currentEntries,
      }),
    }
  }
}
