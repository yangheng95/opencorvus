import * as SessionOwnership from "@/session/ownership-reader"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import type { Session } from "@/session"
import { SessionContext } from "@/session/context"
import { lazy } from "@opencorvus-ai/util/lazy"
import { MissingModelConfigError } from "./model-resolution-error"
import { configOrigins, copyConfigMetadata } from "./core"

export namespace EffectiveConfig {
  export const TASK_SNAPSHOT_KEY = "taskConfigSnapshot"
  export const origins = configOrigins

  export async function snapshotCurrent(): Promise<Config.Info> {
    const current = await Config.get()
    return copyConfigMetadata(current, structuredClone(current))
  }

  type Scope = { taskID?: string; sessionID?: string }

  export async function base(opts?: Scope): Promise<Config.Info> {
    const { root, local } = await source(opts)
    return (await projectBase(root, local)).projectConfig
  }

  /** Bind one selection to one owner. An overlay-only lookup can skip loading its project. */
  export async function layers(opts?: Scope & { expectedProjectID?: string }) {
    const { root, local } = await source(opts, true)
    if (opts?.expectedProjectID !== undefined && root?.projectID !== opts.expectedProjectID) {
      throw new Error(`Configuration owner does not match expected project ${opts.expectedProjectID}`)
    }
    const overlay = parseOverlay(root?.metadata?.configOverlay)
    if (overlay && Config.hasSecurityOverlay(overlay) && root?.kind !== "assistant") {
      throw new Config.SecurityConflict("Session security requires a standalone assistant owner")
    }
    const project = lazy(() => projectBase(root, local))
    const base = async () => (await project()).projectConfig
    return { root, project, overlay, base, effective: async () => Config.mergeOverlay(await base(), overlay ?? {}) }
  }

  export type PreparedSelection = { base: Config.Info; overlay: Config.Overlay; effective: Config.Info }

  /** A wake or operator message is prepared before its overlay commits in the same transaction. */
  export function pendingSelection(
    current: Awaited<ReturnType<typeof layers>>,
    prepared?: PreparedSelection,
  ) {
    if (!prepared) return current
    return { ...current, overlay: prepared.overlay, base: async () => prepared.base, effective: async () => prepared.effective }
  }

  export async function effective(opts?: Scope & { expectedProjectID?: string }): Promise<Config.Info> {
    return (await layers(opts)).effective()
  }

  async function projectBase(root: Session.Info | undefined, local: boolean) {
    if (local || !root) return { projectConfig: await Config.get(), projectDirectory: Instance.project.worktree }
    const directory = await projectDirectory(root)
    const projectConfig = await Instance.provideProjectIdentity({ directory, fn: () => Config.get() })
    return { projectConfig, projectDirectory: directory }
  }

  /** Catalogs display the baseline and its session override together. */
  export async function catalog(sessionID?: string) {
    if (!sessionID) {
      const current = await projectBase(undefined, true)
      return { ...current, effectiveConfig: current.projectConfig, sessionOverlay: undefined, owner: undefined }
    }
    const current = await layers({ sessionID })
    return {
      ...await current.project(),
      effectiveConfig: await current.effective(),
      sessionOverlay: current.overlay,
      owner: current.root,
    }
  }

  /** Bind only the fixed-role model selectors of a live Task-root Turn. Tool,
   * permission and Provider configuration are still read at each step. */
  export function bindTurnModelSelection(initial: Config.Info): (current: Config.Info) => Config.Info {
    const { model, variant } = initial
    const hadAgents = initial.agent !== undefined
    const agentModels = new Map(Object.entries(initial.agent ?? {}).map(([name, agent]) => [
      name, {
        ...(agent && "model" in agent && agent.model !== undefined ? { model: agent.model } : {}),
        ...(agent && "variant" in agent && agent.variant !== undefined ? { variant: agent.variant } : {}),
      },
    ]))
    return (current) => {
      const { model: _model, variant: _variant, agent: currentAgents, ...rest } = current
      const live = new Map(Object.entries(currentAgents ?? {}))
      const agent = Object.fromEntries([...new Set([...live.keys(), ...agentModels.keys()])].flatMap((name) => {
        const currentAgent = live.get(name)
        const settings = { ...currentAgent }
        if ("model" in settings) delete settings.model
        if ("variant" in settings) delete settings.variant
        const selected = agentModels.get(name)
        if (selected && Object.keys(selected).length) return [[name, { ...settings, ...selected }]]
        if (currentAgent && (agentModels.has(name) || Object.keys(settings).length > 0)) return [[name, settings]]
        return []
      }))
      return {
        ...rest,
        ...(model === undefined ? {} : { model }),
        ...(variant === undefined ? {} : { variant }),
        ...(hadAgents || Object.keys(agent).length > 0 ? { agent } : {}),
      }
    }
  }

  export async function directory(opts?: Scope): Promise<string> {
    return (await rootSession(opts))?.directory ?? Instance.directory
  }

  /** A Task may execute outside the project that owns its configuration and capabilities. */
  export async function capabilityProjectDirectory(opts?: Scope): Promise<string> {
    const root = await rootSession(opts)
    return root ? projectDirectory(root) : Instance.project.worktree
  }

  async function projectDirectory(root: Session.Info) {
    const { Project } = await import("@/project/project")
    const project = Project.get(root.projectID)
    if (!project) throw new Error(`Session ${root.id} belongs to missing project ${root.projectID}.`)
    return project.worktree
  }

  export async function overlay(opts?: Scope): Promise<Config.Overlay | undefined> {
    return (await layers(opts)).overlay
  }

  // An ambient root already runs under its owning config context. Explicit targets and
  // descendants must resolve their persisted owner, including outside the current project.
  async function source(opts?: Scope, requireOverlay = false) {
    if (!opts?.taskID && !opts?.sessionID) {
      const ambient = SessionContext.tryUse()
      if (!ambient?.parentID) return { root: ambient, local: true }
    }
    return { root: await rootSession(opts, requireOverlay), local: false }
  }

  async function rootSession(opts?: Scope, requireOverlay = false): Promise<Session.Info | undefined> {
    if (opts?.taskID) {
      const { requireTask } = await import("@/engine/store")
      const taskRoot = requireTask(opts.taskID).session_id
      if (!taskRoot) {
        if (!requireOverlay) return undefined
        throw new MissingModelConfigError({
          message:
            `Task ${opts.taskID} has no bound root session (engine_task.session_id is null); ` +
            `cannot resolve session config overlay. Repair task.session_id — the resolver must not silently fall back to the project base.`,
        })
      }
      if (!requireOverlay || !opts.sessionID) return SessionOwnership.get(taskRoot)
      const root = await rootSession({ sessionID: opts.sessionID })
      if (root?.id !== taskRoot) {
        throw new MissingModelConfigError({
          message:
            `Contradictory model-resolution inputs: taskID ${opts.taskID} binds root session ` +
            `${taskRoot} but sessionID ${opts.sessionID} resolves to root ${root?.id}.`,
        })
      }
      return root
    }
    const id = opts?.sessionID ?? SessionContext.tryUse()?.id
    if (!id) return undefined
    return SessionOwnership.getRoot(id)
  }

  function parseOverlay(raw: unknown): Config.Overlay | undefined {
    return raw === undefined ? undefined : Config.parseStoredOverlay(raw)
  }
}
