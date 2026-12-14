import { createHash } from "node:crypto"
import os from "os"
import { asSchema, jsonSchema, type Tool as AITool } from "ai"
import { Instance } from "../project/instance"
import { ProjectInstanceContext } from "../project/instance-context"
import { createInstanceState } from "../project/instance-state"
import { MemoryInjection } from "@/memory/injection"
import { InstructionPrompt } from "./instruction"
import { SessionEventLog } from "./event-log"
import { SessionRuntimeContext } from "./runtime-context"
import { Project } from "../project/project"
import { Shell } from "@/shell/shell"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import type { ResolvedSkillSurface } from "@/skill/surface"

import PROMPT_SYSTEM from "./prompt/system.txt"
import type { Provider } from "@/provider/provider"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"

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
  // Cache the environment and session-start calendar snapshots per session so
  // multi-step turns and cross-midnight sessions preserve a single static system[0] prefix.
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
    /** Wire-only tool definitions (without `.execute` closures) matching the live turn Byte-0 prefix. */
    readonly tools: Record<string, AITool>
  }

  export const ACTIVE_PREFIX_CONTROL_KIND = "active_prefix_snapshot" as const

  type PersistedWireToolDefinition = {
    readonly name: string
    readonly description?: string
    readonly inputSchema: Record<string, unknown>
    readonly strict?: boolean
  }

  type CachedActivePrefix = {
    readonly snapshot: ActivePrefixSnapshot
    readonly digest: string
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
        ...((tool as { strict?: unknown }).strict === true ? { strict: true } : {}),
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
        ...(record.strict === true ? { strict: true } : {}),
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

  const sessionCalendarState = createInstanceState(
    () => new Map<string, string>(),
    async (snapshots) => {
      snapshots.clear()
    },
    "session-system-calendar",
  )
  const sessionActivePrefixState = createInstanceState(
    () => new Map<string, CachedActivePrefix>(),
    async (snapshots) => {
      snapshots.clear()
    },
    "session-active-prefix-snapshot",
  )
  interface FrozenSessionSkillsSnapshot {
    readonly stableSection: string | undefined
    readonly baselineNames: ReadonlySet<string>
    readonly baselineEntries: readonly SessionRuntimeContext.SkillCatalogSnapshotEntry[]
  }
  const sessionSkillsState = createInstanceState(
    () => new Map<string, FrozenSessionSkillsSnapshot>(),
    async (snapshots) => {
      snapshots.clear()
    },
    "session-system-skills",
  )

  export function recordActivePrefix(sessionID: string, snapshot: ActivePrefixSnapshot): void {
    const snapshots = sessionActivePrefixState()
    const previous = snapshots.get(sessionID)
    const serializedTools = serializeWireTools(snapshot.tools)
    const digest = activePrefixDigest(snapshot, serializedTools)
    snapshots.delete(sessionID)
    snapshots.set(sessionID, { snapshot, digest })
    while (snapshots.size > MAX_SESSION_ENV_SNAPSHOTS) {
      const oldest = snapshots.keys().next().value
      if (!oldest) break
      snapshots.delete(oldest)
    }
    if (previous?.digest === digest) return
    try {
      SessionEventLog.append({
        sessionID,
        kind: "session_control",
        refID: `active-prefix:${digest.slice(0, 16)}`,
        payload: {
          control_kind: ACTIVE_PREFIX_CONTROL_KIND,
          digest,
          provider_id: snapshot.providerID,
          model_id: snapshot.modelID,
          system0: snapshot.system0,
          tools: serializedTools,
        },
      })
    } catch {
      // Synthetic non-persisted unit-test session IDs or closed DB contexts stay in-memory only.
    }
  }

  function hydrateActivePrefixFromEventLog(sessionID: string): CachedActivePrefix | undefined {
    try {
      const events = SessionEventLog.listAfterLatestKind(sessionID, {
        checkpointKind: "compaction_checkpoint",
        kinds: ["session_control"],
      })
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const payload = events[i]!.payload
        if (payload.control_kind !== ACTIVE_PREFIX_CONTROL_KIND) continue
        if (
          typeof payload.provider_id !== "string" ||
          typeof payload.model_id !== "string" ||
          typeof payload.system0 !== "string"
        ) {
          continue
        }
        const tools = deserializeWireTools(payload.tools)
        const snapshot: ActivePrefixSnapshot = {
          providerID: payload.provider_id,
          modelID: payload.model_id,
          system0: payload.system0,
          tools,
        }
        const digest = typeof payload.digest === "string" ? payload.digest : activePrefixDigest(snapshot, serializeWireTools(tools))
        return { snapshot, digest }
      }
    } catch {
      // Ignore outside initialized DB contexts.
    }
    return undefined
  }

  export function activePrefix(sessionID: string): ActivePrefixSnapshot | undefined {
    const snapshots = sessionActivePrefixState()
    const existing = snapshots.get(sessionID)
    if (existing) {
      snapshots.delete(sessionID)
      snapshots.set(sessionID, existing)
      return existing.snapshot
    }
    const hydrated = hydrateActivePrefixFromEventLog(sessionID)
    if (!hydrated) return undefined
    snapshots.set(sessionID, hydrated)
    while (snapshots.size > MAX_SESSION_ENV_SNAPSHOTS) {
      const oldest = snapshots.keys().next().value
      if (!oldest) break
      snapshots.delete(oldest)
    }
    return hydrated.snapshot
  }

  export function clearSession(sessionID: string) {
    const prefix = `${sessionID}\0`
    for (const { state: snapshots } of sessionEnvironmentState.inspectAll()) {
      for (const key of Array.from(snapshots.keys())) {
        if (key.startsWith(prefix)) snapshots.delete(key)
      }
    }
    for (const { state: calendars } of sessionCalendarState.inspectAll()) {
      calendars.delete(sessionID)
    }
    for (const { state: prefixes } of sessionActivePrefixState.inspectAll()) {
      prefixes.delete(sessionID)
    }
    for (const { state: skillSnapshots } of sessionSkillsState.inspectAll()) {
      for (const key of Array.from(skillSnapshots.keys())) {
        if (key.startsWith(prefix)) skillSnapshots.delete(key)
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

  async function resolveCoreHeaderOverride(sessionID?: string): Promise<string | undefined> {
    if (ProjectInstanceContext.tryUse()) {
      const cfg = await EffectiveConfig.effective(sessionID ? { sessionID } : undefined)
      return cfg.prompt?.["core_header"]
    }
    return (await Config.getGlobal()).prompt?.["core_header"]
  }

  /** Resolve the core system prompt string, respecting config.prompt.core_header override. */
  export async function instructions(): Promise<string> {
    return (await resolveCoreHeaderOverride()) ?? PROMPT_SYSTEM
  }

  export async function provider(_model: Provider.Model, opts?: { sessionID?: string }) {
    const override = await resolveCoreHeaderOverride(opts?.sessionID)
    if (override) return [override]
    return [PROMPT_SYSTEM]
  }

  export function calendar(now = new Date()): string {
    return SessionRuntimeContext.formatCalendar(now)
  }

  /**
   * Session-frozen calendar snapshot when no persisted `sessionCreatedAt`
   * timestamp is available.
   */
  export function sessionCalendar(sessionID?: string, now = new Date()): string {
    if (!sessionID) return calendar(now)
    const snapshots = sessionCalendarState()
    const existing = snapshots.get(sessionID)
    if (existing) {
      // Refresh LRU position so active long-lived sessions are not evicted by short-lived subagents.
      snapshots.delete(sessionID)
      snapshots.set(sessionID, existing)
      return existing
    }
    const rendered = calendar(now)
    snapshots.set(sessionID, rendered)
    if (snapshots.size > MAX_SESSION_ENV_SNAPSHOTS) {
      const oldest = snapshots.keys().next().value
      if (oldest !== undefined) snapshots.delete(oldest)
    }
    return rendered
  }

  /**
   * Deterministic static `environment:calendar` baseline for `system[0]`,
   * derived from persisted `sessionCreatedAt` so `system[0]` stays 100%
   * byte-identical across midnight and across process restarts. Subsequent
   * date/timezone changes are persisted as visible `runtime_context` history
   * parts rather than wire-only volatile system blocks.
   */
  export function sessionCalendarBaseline(input?: {
    sessionID?: string
    sessionCreatedAt?: number
    now?: Date
  }): string {
    if (typeof input?.sessionCreatedAt === "number" && Number.isFinite(input.sessionCreatedAt)) {
      return calendar(new Date(input.sessionCreatedAt))
    }
    return sessionCalendar(input?.sessionID, input?.now ?? new Date())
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

    const rendered = [
      `You are powered by the model named ${model.api.id}. The exact model ID is ${model.providerID}/${model.api.id}`,
      `Here is some useful information about the environment you are running in:`,
      `<env>`,
      `  Working directory: ${Instance.directory}`,
      `  Workspace root folder: ${Instance.worktree}`,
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

  export async function skills(
    _agent: SessionAgentRuntime,
    input: { surface: ResolvedSkillSurface },
  ): Promise<string | undefined> {
    const surface = input.surface
    if (!surface.tool_available) return
    const mission = surface.family === "mission"
    const toolID = surface.tool_id
    const directive = mission ? "mission" : "skill"
    const label = mission ? "Mission Skill" : "Skill"
    const compatible = surface.skills
      .filter((skill) => skill.enabled)
      .slice()
      .sort((left, right) => left.name.localeCompare(right.name))
    const skillRows =
      compatible.length === 0
        ? ["- none: No enabled skills are currently mounted for this agent in this turn."]
        : compatible.map((s) => `- ${s.name}: ${s.description}`)

    return [
      `## ${label} Policy`,
      "",
      mission
        ? `Mounted Mission Skills coordinate Mission-owned work across fixed-profile Tasks. Inspect \`<available_skills>\` before planning, call \`${toolID}\` with \`query\` to search or exact \`name\` to load full instructions (and \`file\` for relative supporting files; never pass Skill cache paths to \`read\`), and follow loaded contracts without repeating completed acquisitions.`
        : `Mounted Skills bundle tested workflows, evidence rules, and supporting files. Inspect \`<available_skills>\` before planning or tool use, call \`${toolID}\` with \`query\` to search or exact \`name\` to load instructions first (and \`file\` for relative supporting files; never pass Skill cache paths to \`read\`), and follow the loaded contract.`,
      `An explicit user directive \`@${directive}("<exact-name>")\` is mandatory: call \`${toolID}\` with that exact name ${
        mission
          ? "before planning, writing Mission state, or creating a child Task"
          : "before planning, delegation, or execution"
      } (never substitute or fake loading; additive with other relevant skills).`,
      "",
      "<available_skills>",
      ...skillRows,
      "</available_skills>",
    ].join("\n")
  }

  /**
   * Freeze the initial `<available_skills>` section per `(sessionID, agent, tool_id)` inside
   * immutable `system[0]` (and persist the structured baseline into `SessionEventLog` so it
   * survives process restarts until the next compaction checkpoint). Returns both `baselineEntries`
   * and live `currentEntries` so `SessionLoop` compares against the latest visible catalog in
   * conversation history and emits a full-replacement `<available_skills_update>` whenever skills
   * are added, removed, disabled, re-enabled, updated, or emptied.
   */
  export async function sessionSkills(
    agent: SessionAgentRuntime,
    input: { sessionID?: string; surface: ResolvedSkillSurface; deferPersistBaseline?: boolean },
  ): Promise<{
    stable?: string
    baselineEntries: readonly SessionRuntimeContext.SkillCatalogSnapshotEntry[]
    currentEntries: readonly SessionRuntimeContext.SkillCatalogSnapshotEntry[]
    toolAvailable: boolean
    newlyMounted: Array<{ name: string; description: string }>
    commitBaseline?: () => void
  }> {
    const surface = input.surface
    const compatible = surface.tool_available
      ? SessionRuntimeContext.normalizeSkillCatalogEntries(
          surface.skills
            .filter((skill) => skill.enabled)
            .map((skill) => ({ name: skill.name, description: skill.description })),
        )
      : []
    if (!input.sessionID) {
      return {
        stable: surface.tool_available ? await skills(agent, { surface }) : undefined,
        baselineEntries: compatible,
        currentEntries: compatible,
        toolAvailable: surface.tool_available,
        newlyMounted: [],
      }
    }
    const cacheKey = `${input.sessionID}\0${surface.agent}\0${surface.tool_id}`
    const snapshots = sessionSkillsState()
    let existing = snapshots.get(cacheKey)
    if (existing) {
      snapshots.delete(cacheKey)
      snapshots.set(cacheKey, existing)
    } else {
      const persisted = SessionRuntimeContext.loadSkillSurfaceBaseline(input.sessionID, surface.agent, surface.tool_id)
      if (persisted) {
        existing = persisted
        snapshots.set(cacheKey, existing)
        while (snapshots.size > MAX_SESSION_ENV_SNAPSHOTS) {
          const oldest = snapshots.keys().next().value
          if (!oldest) break
          snapshots.delete(oldest)
        }
      } else {
        const stableSection = surface.tool_available ? await skills(agent, { surface }) : undefined
        const baselineList = compatible.map((item) => item.name)
        const nextBaseline: FrozenSessionSkillsSnapshot = {
          stableSection,
          baselineNames: new Set(baselineList),
          baselineEntries: compatible,
        }
        const sessionID = input.sessionID
        const commitBaseline = () => {
          SessionRuntimeContext.saveSkillSurfaceBaseline({
            sessionID,
            agent: surface.agent,
            toolID: surface.tool_id,
            baselineNames: baselineList,
            baselineEntries: compatible,
            stableSection,
          })
          snapshots.set(cacheKey, nextBaseline)
          while (snapshots.size > MAX_SESSION_ENV_SNAPSHOTS) {
            const oldest = snapshots.keys().next().value
            if (!oldest) break
            snapshots.delete(oldest)
          }
        }
        if (input.deferPersistBaseline) {
          return {
            stable: stableSection,
            baselineEntries: compatible,
            currentEntries: compatible,
            toolAvailable: surface.tool_available,
            newlyMounted: [],
            commitBaseline,
          }
        }
        commitBaseline()
        existing = nextBaseline
      }
    }
    const newlyMounted = compatible
      .filter((item) => !existing!.baselineNames.has(item.name))
      .map((item) => ({ name: item.name, description: item.description }))
    return {
      stable: existing.stableSection,
      baselineEntries: existing.baselineEntries,
      currentEntries: compatible,
      toolAvailable: surface.tool_available,
      newlyMounted,
    }
  }
}
