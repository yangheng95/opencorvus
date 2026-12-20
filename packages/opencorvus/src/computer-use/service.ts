import crypto, { randomUUID } from "node:crypto"
import { readModelImageDimensions } from "@/session/model-image-input"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { AttachmentStore } from "@/storage/attachment-store"
import { SessionEventLog } from "@/session/event-log"
import { builtinGuidance } from "@/skill/builtin-guidance"
import { withKeyedLock } from "@/util/lock"
import { computeAccessibilityDiff } from "@/util/accessibility-diff"
import { windowKey, withPhysicalDesktop } from "./desktop-coordination"
import {
  ComputerActParamsSchema,
  ComputerDiscoverParamsSchema,
  ComputerObserveParamsSchema,
  ComputerSessionParamsSchema,
  ComputerUseConfigSchema,
  ComputerUseError,
  DEFAULT_COMPUTER_USE_CONFIG,
  normalizeComputerError,
  type ComputerActParams,
  type ComputerAction,
  type ComputerCaptureScope,
  type ComputerDiscoverParams,
  type ComputerObserveParams,
  type ComputerSessionParams,
  type ComputerUseConfig,
  type DiscoveredWindow,
} from "./protocol"
import {
  assertDesktopPointAllowed,
  assertWindowAllowed,
  classifyWindowKind,
  computeWindowOcclusion,
  evaluateWindowPolicy,
  wrapUntrustedDesktopContent,
} from "./safety"
import { NativeCuaComputerBackend, NativeSessionCleanupError, type ComputerBackend, type RawWindowRecord, type RawWindowState } from "./backend"

export interface ComputerOwnershipStatus {
  sessionId: string
  ownerSessionID: string
  ownership: "agent" | "human"
  effectiveScope: "window" | "desktop"
  desktopUnlocked: boolean
  driverVersion: string
  activeTarget?: { pid: number; windowId: number; appName: string; title: string }
  desktopPreserved?: true
  freshObservationRequired?: true
}

interface WindowObservation {
  version: string
  kind: "window"
  snapshotId: string
  target: NonNullable<ComputerOwnershipStatus["activeTarget"]>
  elements: RawWindowState["elements"]
}

const WINDOW_CONTROL_SAMPLE_LIMIT = 120

function observationCoverage(state: RawWindowState, request?: ComputerObserveParams) {
  // A driver can exhaust its own traversal budget even for an unbounded
  // request. A partial tree cannot establish the next diff's baseline.
  const partial = state.degraded || state.walk?.truncated || state.walk?.elements_complete === false
  if (!partial && !request?.query && !request?.max_elements && !request?.max_depth) return undefined
  return {
    ...state.walk,
    ...(request?.query ? {
      tree_query: request.query, elements_scope: "query_tree", sample_scope: "query_tree",
    } : {}),
    ...(request?.max_elements ? { max_nodes: request.max_elements } : {}),
    ...(request?.max_depth ? { max_depth: request.max_depth } : {}),
    ...(request?.timeout_ms ? { timeout_ms: request.timeout_ms } : {}),
    ...(state.degraded ? { degraded: true, degraded_reason: state.degradedReason } : {}),
  }
}

function bindWindowAction(action: ComputerAction, index: number, observation: WindowObservation): ComputerAction {
  if (action.kind === "launch_app") return action
  const observed = { pid: observation.target.pid, window_id: observation.target.windowId }
  const requested = {
    pid: action.pid ?? observed.pid,
    window_id: ("window_id" in action ? action.window_id : undefined) ?? observed.window_id,
  }
  if (requested.pid !== observed.pid || requested.window_id !== observed.window_id) {
    throw new ComputerUseError("STALE_OBSERVATION",
      `Action ${index + 1} targets another window. Observe that window before acting on it.`,
      { index, observed, requested })
  }
  if (action.kind === "close_app") return action
  if ("element_index" in action || "element_token" in action) {
    const { element_index, element_token, ...rest } = action
    if (element_index !== undefined || element_token !== undefined) {
      // A filtered result keeps the original, sparse indices. Only the
      // driver's token from this observation can address the control.
      const control = observation.elements.find((element) =>
        (element_token === undefined || element.element_token === element_token) &&
        (element_index === undefined || element.element_index === element_index)
      )
      if (typeof control?.element_token !== "string" || !control.element_token) {
        throw new ComputerUseError("STALE_OBSERVATION",
          `Action ${index + 1} references a control outside the current window snapshot. Observe again.`,
          { index, observed, snapshot_id: observation.snapshotId })
      }
      return { ...rest, ...requested, element_token: control.element_token }
    }
  }
  return { ...action, ...requested }
}

interface DesktopObservationRecord {
  version: string
  kind: "desktop"
  snapshotId: string
  observationDigest: string
  displayId: string
  width: number
  height: number
  at: number
}

interface ComputerSessionEntry {
  sessionId: string
  ownerSessionID: string
  captureScope: ComputerCaptureScope
  effectiveScope: "window" | "desktop"
  desktopUnlocked: boolean
  driverVersion: string
  ownership: "agent" | "human"
  abortController: AbortController
  windowTrees: Map<string, string>
  observation?: WindowObservation | DesktopObservationRecord
}

export interface ComputerToolResult {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Array<{
    type: "file"
    mime: string
    filename?: string
    url: string
  }>
}

let snapshotSeq = 0

async function resolveComputerConfig(override?: Config.Info): Promise<ComputerUseConfig> {
  const cfg = override ?? (await Config.get())
  const raw = cfg.computer
  if (raw === undefined) return { ...DEFAULT_COMPUTER_USE_CONFIG }
  return ComputerUseConfigSchema.parse(raw)
}

async function persistScreenshot(base64: string, signal: AbortSignal) {
  const bytes = Buffer.from(base64, "base64")
  const image = readModelImageDimensions(bytes)
  if (!image) throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Driver returned an unrecognized screenshot format.")
  const mime = `image/${image.format}`
  const ref = await AttachmentStore.write(Instance.project.id, bytes, mime, { generatedStem: "computer" }, signal)
  return {
    attachment: { type: "file" as const, mime: ref.mime, filename: ref.filename, url: ref.url },
    sha: ref.sha,
    width: image.width,
    height: image.height,
  }
}

// The conversation owns its only published session and the native operations
// that must settle before that owner or its project can be released.
function destroyedSession(sessionId: string): ComputerToolResult {
  return {
    title: "Computer session destroyed",
    output: JSON.stringify({ session_id: sessionId, destroyed: true }, null, 2),
    metadata: { computer: { sessionId: sessionId, destroyed: true } },
  }
}

interface ComputerOwner {
  controller: AbortController
  operations: Map<Promise<unknown>, string | undefined>
  session?: ComputerSessionEntry
  cleanupID?: string
  closing?: Promise<void>
}

export class ComputerUseService {
  private readonly owners = new Map<string, ComputerOwner>()
  private readonly sessionLocks = new Map<string, Promise<unknown>>()
  private shutdown?: Promise<void>

  constructor(private readonly backend: ComputerBackend = new NativeCuaComputerBackend()) {}

  private async run<T>(
    ownerID: string,
    caller: AbortSignal | undefined,
    execute: (owner: ComputerOwner, signal: AbortSignal) => Promise<T>,
    targetSessionID?: string,
  ): Promise<T> {
    if (this.shutdown) throw new ComputerUseError("COMPUTER_RUN_REVOKED", "Computer service disposed.")
    caller?.throwIfAborted()
    let owner = this.owners.get(ownerID)
    if (!owner) {
      owner = { controller: new AbortController(), operations: new Map() }
      this.owners.set(ownerID, owner)
    }
    const lifetime = owner.controller.signal
    lifetime.throwIfAborted()
    const signal = caller ? AbortSignal.any([lifetime, caller]) : lifetime
    const operation = execute(owner, signal)
    owner.operations.set(operation, targetSessionID)
    try {
      return await operation
    } finally {
      owner.operations.delete(operation)
      if (!owner.session && !owner.cleanupID && !owner.closing && !owner.operations.size) this.owners.delete(ownerID)
    }
  }

  private async finishCleanup(owner: ComputerOwner) {
    const id = owner.cleanupID
    if (!id) return
    await this.backend.endSession(id)
    owner.cleanupID = undefined
  }

  private async end(owner: ComputerOwner, entry: ComputerSessionEntry, reason: string): Promise<void> {
    owner.cleanupID = entry.sessionId
    owner.session = undefined
    this.revoke(entry, reason)
    // The native driver cannot retract a dispatched call. Let it finish before
    // releasing its session, independently of operations on other desktops.
    const running = [...owner.operations].filter(([, target]) => target === entry.sessionId)
    await Promise.allSettled(running.map(([job]) => job))
    await this.finishCleanup(owner)
  }

  private assertEnabled(config: ComputerUseConfig): void {
    if (!config.enabled) {
      throw new ComputerUseError("COMPUTER_DISABLED", "Built-in Computer Use is disabled by config.computer.enabled.")
    }
  }

  private requireSession(ownerSessionID: string, sessionId: string): ComputerSessionEntry {
    const entry = this.owners.get(ownerSessionID)?.session
    if (!entry || entry.sessionId !== sessionId) {
      throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", `Computer session ${JSON.stringify(sessionId)} not found.`, {
        sessionId,
      })
    }
    return entry
  }

  private assertAgentOwned(entry: ComputerSessionEntry): void {
    if (entry.ownership !== "agent") {
      throw new ComputerUseError(
        "COMPUTER_RUN_REVOKED",
        `Computer session ${entry.sessionId} is under human takeover. Wait for the user to return control, then observe fresh state.`,
        { sessionId: entry.sessionId },
      )
    }
  }

  // Capture the current control lifetime before any await. A handoff rotates
  // the controller, but must never grant the new lifetime to an older request.
  private operationSignal(entry: ComputerSessionEntry, caller?: AbortSignal): AbortSignal {
    this.assertAgentOwned(entry)
    const control = entry.abortController.signal
    return caller ? AbortSignal.any([control, caller]) : control
  }

  private revoke(entry: ComputerSessionEntry, message: string): void {
    entry.abortController.abort(new ComputerUseError("COMPUTER_RUN_REVOKED", message))
    this.invalidateObservations(entry)
  }

  private invalidateObservations(entry: ComputerSessionEntry): void {
    entry.observation = undefined
    entry.windowTrees.clear()
  }

  private validateWindowObservation(
    entry: ComputerSessionEntry,
    target: RawWindowRecord | undefined,
    state: RawWindowState,
  ): void {
    // Some apps expose background controls even while minimized. An empty
    // filtered search in a visible window is also a legitimate result.
    if (state.elements.length || state.screenshotBase64 || !target || (target.is_on_screen && !target.minimized)) return
    this.invalidateObservations(entry)
    const visibility = target.minimized ? "minimized" : "off screen"
    throw new ComputerUseError(
      "COMPUTER_TARGET_OCCLUDED",
      `The target window is ${visibility}. No controls or screenshot were available. Observe it again when visible.`,
      { pid: target.pid, window_id: target.window_id, minimized: target.minimized, is_on_screen: target.is_on_screen },
    )
  }

  private recordOwnershipEvent(entry: ComputerSessionEntry): void {
    try {
      SessionEventLog.append({
        sessionID: entry.ownerSessionID,
        kind: "session_control",
        refID: `computer:${entry.sessionId}:${Date.now()}`,
        payload: {
          control: "computer_ownership_changed",
          computerSessionId: entry.sessionId,
          ownership: entry.ownership,
          effectiveScope: entry.effectiveScope,
          desktopUnlocked: entry.desktopUnlocked,
          freshObservationRequired: !entry.observation,
          ...(entry.observation?.kind === "window" ? { activeTarget: entry.observation.target } : {}),
        },
      })
    } catch {}
  }

  private toStatus(entry: ComputerSessionEntry, extras?: { desktopPreserved?: true }): ComputerOwnershipStatus {
    return {
      sessionId: entry.sessionId,
      ownerSessionID: entry.ownerSessionID,
      ownership: entry.ownership,
      effectiveScope: entry.effectiveScope,
      desktopUnlocked: entry.desktopUnlocked,
      driverVersion: entry.driverVersion,
      ...(entry.observation?.kind === "window" ? { activeTarget: entry.observation.target } : {}),
      ...(extras?.desktopPreserved ? { desktopPreserved: true as const } : {}),
      ...(entry.ownership === "agent" && !entry.observation ? { freshObservationRequired: true as const } : {}),
    }
  }

  async session(
    ownerSessionID: string,
    input: ComputerSessionParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerSessionParamsSchema.parse(input)
    const original = this.owners.get(ownerSessionID)?.session
    const sessionID = params.session_id ?? original?.sessionId
    const caller = params.action === "escalate_desktop" && original
      ? this.operationSignal(original, options?.signal)
      : options?.signal
    return this.run(ownerSessionID, caller, (owner, signal) =>
      withKeyedLock(this.sessionLocks, ownerSessionID, async () => {
        const config = await resolveComputerConfig(options?.config)
        this.assertEnabled(config)
        signal.throwIfAborted()

        if (params.action === "health") {
          const report = await this.backend.healthReport()
          return {
            title: "Computer driver health report",
            output: JSON.stringify(report, null, 2),
            metadata: { computer: { health: report } },
          }
        }

        if (owner.cleanupID && (params.action === "attach" || (params.action === "destroy" && (!sessionID || owner.cleanupID === sessionID)))) {
          const sessionId = owner.cleanupID
          await this.finishCleanup(owner)
          if (params.action === "destroy") return destroyedSession(sessionId)
        }
        if (params.action === "attach") {
          let entry = owner.session
          if (!entry) {
            const captureScope = params.capture_scope ?? config.default_capture_scope
            const sessionId = `cs_${randomUUID().slice(0, 10)}`
            const started = await this.backend.startSession({
              sessionId,
              captureScope,
              agentCursor: params.agent_cursor ?? config.agent_cursor,
            }).catch(error => {
              if (error instanceof NativeSessionCleanupError) owner.cleanupID = error.sessionId
              throw error
            })
            if (signal.aborted) {
              owner.cleanupID = sessionId
              await this.finishCleanup(owner)
              signal.throwIfAborted()
            }
            entry = {
              sessionId,
              ownerSessionID,
              captureScope,
              effectiveScope: started.effectiveScope,
              desktopUnlocked: started.desktopUnlocked,
              driverVersion: started.driverVersion,
              ownership: "agent",
              abortController: new AbortController(),
              windowTrees: new Map(),
            }
            owner.session = entry
            this.recordOwnershipEvent(entry)
          }
          this.assertAgentOwned(entry)
          const status = this.toStatus(entry)
          return {
            title: `Computer session attached (${entry.effectiveScope})`,
            output: JSON.stringify({ ...status, instructions: builtinGuidance("computer-use") }, null, 2),
            metadata: { computer: status },
          }
        }

        if (params.action === "status" && params.session_id === undefined) {
          // Resolve the live owner under the same lock as attach and destroy.
          const sessions = owner.session ? [this.toStatus(owner.session)] : []
          return {
            title: "Computer session status",
            output: JSON.stringify({ sessions }, null, 2),
            metadata: { computer: { action: "status", count: sessions.length } },
          }
        }

        const id = sessionID ?? owner.session?.sessionId
        if (!id) {
          throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", "No active Computer session for this conversation.")
        }
        const entry = this.requireSession(ownerSessionID, id)
        if (params.action === "status") {
          const status = this.toStatus(entry)
          return {
            title: `Computer session status (${status.ownership})`,
            output: JSON.stringify(status, null, 2),
            metadata: { computer: status },
          }
        }

        if (params.action === "escalate_desktop") {
          const control = this.operationSignal(entry, signal)
          if (!params.reason) {
            throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "escalate_desktop requires an explicit `reason`.")
          }
          const escalated = await this.backend.escalateSession({
            sessionId: entry.sessionId,
            reason: params.reason,
            detail: params.detail,
          })
          // An escalation already accepted by the driver changes its actual
          // scope even if control was handed off while the request was in flight.
          if (owner.session === entry) {
            entry.effectiveScope = escalated.effectiveScope
            entry.desktopUnlocked = escalated.desktopUnlocked
            this.recordOwnershipEvent(entry)
          }
          control.throwIfAborted()
          const status = this.toStatus(entry)
          return {
            title: "Computer session escalated to desktop scope",
            output: JSON.stringify(status, null, 2),
            metadata: { computer: status },
          }
        }

        await this.end(owner, entry, "Computer session destroyed.")
        return destroyedSession(entry.sessionId)
      }, undefined, signal),
    )
  }

  async discover(
    ownerSessionID: string,
    input: ComputerDiscoverParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerDiscoverParamsSchema.parse(input)
    return this.run(ownerSessionID, options?.signal, async (_, signal) => {
      const config = await resolveComputerConfig(options?.config)
      this.assertEnabled(config)
      signal.throwIfAborted()
      const result = await this.discoverTargets(params, config)
      signal.throwIfAborted()
      return result
    })
  }

  private async discoverTargets(params: ComputerDiscoverParams, config: ComputerUseConfig): Promise<ComputerToolResult> {

    if (params.action === "list_windows") {
      const rawWindows = await this.backend.listWindows({
        pid: params.pid,
        onScreenOnly: params.on_screen_only,
      })
      const windows: DiscoveredWindow[] = rawWindows.map((win) => {
        const policy = evaluateWindowPolicy({ pid: win.pid, appName: win.app_name, title: win.title }, config)
        return {
          ...win,
          window_kind: classifyWindowKind(win.app_name),
          ...(!policy.allowed
            ? {
                blocked_reason:
                  policy.code === "COMPUTER_SELF_CONTROL_FORBIDDEN"
                    ? ("self_control_protected" as const)
                    : ("sensitive_app_denied" as const),
              }
            : {}),
        }
      })
      return {
        title: `Discovered ${windows.length} windows`,
        output: JSON.stringify({ windows }, null, 2),
        metadata: { computer: { windowCount: windows.length } },
      }
    }

    if (params.action === "list_apps") {
      const apps = await this.backend.listApps()
      return {
        title: `Discovered ${apps.length} applications`,
        output: JSON.stringify({ apps }, null, 2),
        metadata: { computer: { appCount: apps.length } },
      }
    }

    const tree = await this.backend.getDesktopAccessibilityTree()
    return {
      title: "Desktop accessibility overview",
      output: wrapUntrustedDesktopContent({
        appName: "desktop",
        kind: "desktop_tree",
        body: JSON.stringify(tree, null, 2),
      }),
      metadata: { computer: { mode: "desktop_tree" } },
    }
  }

  async observe(
    ownerSessionID: string,
    input: ComputerObserveParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerObserveParamsSchema.parse(input)
    const entry = this.requireSession(ownerSessionID, params.session_id)
    const control = this.operationSignal(entry, options?.signal)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

    return this.run(ownerSessionID, control, (_, signal) => withPhysicalDesktop(signal, async (versions) => {
      if (params.mode === "desktop") {
        if (!entry.desktopUnlocked) {
          throw new ComputerUseError(
            "COMPUTER_DESKTOP_NOT_ESCALATED",
            "Full-desktop observation requires explicit computer_session(action='escalate_desktop') first. Use window mode by default.",
            { sessionId: entry.sessionId },
          )
        }
        const desktop = await this.backend.getDesktopState(entry.sessionId)
        signal.throwIfAborted()
        const stored = await persistScreenshot(desktop.screenshotBase64, signal)
        signal.throwIfAborted()
        const snapshotId = `csnap_${++snapshotSeq}_${stored.sha.slice(0, 8)}`
        const digest = crypto
          .createHash("sha256")
          .update(entry.sessionId)
          .update("\0")
          .update(desktop.display_id)
          .update("\0")
          .update(snapshotId)
          .update("\0")
          .update(`${stored.width}x${stored.height}`)
          .update("\0")
          .update(stored.sha)
          .digest("hex")
        const version = await versions.observe("desktop")
        signal.throwIfAborted()
        entry.observation = {
          kind: "desktop",
          version,
          snapshotId,
          observationDigest: digest,
          displayId: desktop.display_id,
          width: stored.width,
          height: stored.height,
          at: Date.now(),
        }

        const payload = {
          session_id: entry.sessionId,
          mode: "desktop",
          display_id: desktop.display_id,
          snapshot_id: snapshotId,
          observation_digest: digest,
          width: stored.width,
          height: stored.height,
          screenshot: { attachmentUrl: stored.attachment.url, sha: stored.sha },
        }
        return {
          title: `Computer desktop observed (${stored.width}x${stored.height})`,
          output: JSON.stringify(payload, null, 2),
          attachments: [stored.attachment],
          metadata: { computer: { ...this.toStatus(entry), ...payload } },
        }
      }

      if (typeof params.pid !== "number" || typeof params.window_id !== "number") {
        throw new ComputerUseError(
          "COMPUTER_BACKEND_ERROR",
          `mode=${params.mode} requires both pid and window_id from computer_discover.`,
        )
      }

      const rawWindows = await this.backend.listWindows()
      signal.throwIfAborted()
      const discovered: DiscoveredWindow[] = rawWindows.map((w) => ({
        ...w,
        window_kind: classifyWindowKind(w.app_name),
      }))
      const targetWindow = discovered.find((w) => w.pid === params.pid && w.window_id === params.window_id)
      assertWindowAllowed(
        { pid: params.pid, appName: targetWindow?.app_name, title: targetWindow?.title },
        config,
      )

      if (params.mode === "zoom") {
        if (!params.region) {
          throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "zoom mode requires `region: { x1, y1, x2, y2 }`.")
        }
        const zoomed = await this.backend.zoom({
          sessionId: entry.sessionId,
          pid: params.pid,
          windowId: params.window_id,
          ...params.region,
        })
        signal.throwIfAborted()
        const stored = await persistScreenshot(zoomed.screenshotBase64, signal)
        signal.throwIfAborted()
        const payload = {
          session_id: entry.sessionId,
          mode: "zoom",
          pid: params.pid,
          window_id: params.window_id,
          width: stored.width,
          height: stored.height,
          from_zoom_hint: "Pass from_zoom: true to click, double_click or right_click to translate zoom coordinates.",
          screenshot: { attachmentUrl: stored.attachment.url, sha: stored.sha },
        }
        return {
          title: `Computer zoom (${stored.width}x${stored.height})`,
          output: JSON.stringify(payload, null, 2),
          attachments: [stored.attachment],
          metadata: { computer: { ...this.toStatus(entry), ...payload } },
        }
      }

      // Window mode (UIA / AX / AT-SPI2 + optional screenshot + Z-Order occlusion + incremental diff)
      const state = await this.backend.getWindowState({
        sessionId: entry.sessionId,
        pid: params.pid,
        windowId: params.window_id,
        includeScreenshot: params.include_screenshot,
        query: params.query,
        maxElements: params.max_elements,
        maxDepth: params.max_depth,
        timeoutMs: params.timeout_ms,
      })
      signal.throwIfAborted()
      const appName = state.app_name || targetWindow?.app_name || "unknown"
      const title = state.title || targetWindow?.title || ""
      assertWindowAllowed({ pid: params.pid, appName, title }, config)
      this.validateWindowObservation(entry, targetWindow, state)

      const occlusion = computeWindowOcclusion(targetWindow, discovered)

      const key = windowKey(params.pid, params.window_id)
      const previous = entry.windowTrees.get(key)
      const coverage = observationCoverage(state, params)
      const diffResult = computeAccessibilityDiff(previous, state.tree_markdown, {
        forceFull: !params.diff || Boolean(coverage),
      })

      const snapshotId = `wsnap_${++snapshotSeq}_${crypto
        .createHash("sha256")
        .update(key)
        .update("\0")
        .update(state.tree_markdown)
        .digest("hex")
        .slice(0, 8)}`

      const stored = state.screenshotBase64
        ? await persistScreenshot(state.screenshotBase64, signal)
        : undefined
      const version = await versions.observe(key)
      signal.throwIfAborted()
      if (coverage) entry.windowTrees.delete(key)
      else entry.windowTrees.set(key, state.tree_markdown)
      entry.observation = {
        kind: "window",
        version,
        snapshotId,
        target: { pid: params.pid, windowId: params.window_id, appName, title },
        elements: state.elements,
      }

      const header = {
        session_id: entry.sessionId,
        mode: "window",
        snapshot_id: snapshotId,
        snapshot_kind: diffResult.kind,
        pid: params.pid,
        window_id: params.window_id,
        app_name: appName,
        title,
        window_kind: classifyWindowKind(appName),
        occlusion,
        ...(coverage ? { coverage } : {}),
        element_count: state.elementCount,
        elements_sample: state.elements.slice(0, WINDOW_CONTROL_SAMPLE_LIMIT),
        ...(stored ? { screenshot: { attachmentUrl: stored.attachment.url, sha: stored.sha, width: stored.width, height: stored.height } } : {}),
      }

      const fencedTree = wrapUntrustedDesktopContent({
        appName,
        pid: params.pid,
        windowId: params.window_id,
        kind: `ax_${diffResult.kind}`,
        body: diffResult.content,
      })

      return {
        title: `Observed window ${appName} (${state.elements.length} controls)`,
        output: `${JSON.stringify(header)}\n\n${fencedTree}`,
        ...(stored
          ? { attachments: [stored.attachment] }
          : {}),
        metadata: { computer: { ...this.toStatus(entry), snapshotId, occlusion } },
      }
    }), entry.sessionId)
  }

  async act(
    ownerSessionID: string,
    input: ComputerActParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerActParamsSchema.parse(input)
    const entry = this.requireSession(ownerSessionID, params.session_id)
    const observation = entry.observation
    const control = this.operationSignal(entry, options?.signal)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

    return this.run(ownerSessionID, control, (_, signal) => withPhysicalDesktop(signal, async (versions) => {
      const isDesktop = (action: ComputerAction) => "scope" in action && action.scope === "desktop"
      const hasDesktopAction = params.actions.some(isDesktop)
      const hasWindowAction = params.actions.some((action) => action.kind !== "launch_app" && !isDesktop(action))
      if (hasWindowAction && hasDesktopAction) {
        throw new ComputerUseError("STALE_OBSERVATION", "Window and desktop actions require separate observations.")
      }
      if ((hasWindowAction || hasDesktopAction) && observation !== entry.observation) {
        throw new ComputerUseError("STALE_OBSERVATION", "The observation changed while this group was queued. Observe again.")
      }
      if (params.snapshot_id && params.snapshot_id !== observation?.snapshotId) {
        throw new ComputerUseError("STALE_OBSERVATION", "The supplied snapshot is stale. Observe again.")
      }
      if (params.observation_digest && (observation?.kind !== "desktop" || params.observation_digest !== observation.observationDigest)) {
        throw new ComputerUseError("STALE_OBSERVATION", "The supplied desktop observation is stale. Observe again.")
      }

      let actions = params.actions
      let target: WindowObservation["target"] | undefined
      if (hasDesktopAction) {
        if (!entry.desktopUnlocked) {
          throw new ComputerUseError(
            "COMPUTER_DESKTOP_NOT_ESCALATED",
            "Desktop-scope actions require computer_session(action='escalate_desktop') first.",
          )
        }
        if (observation?.kind !== "desktop") {
          throw new ComputerUseError("STALE_OBSERVATION", "Observe the desktop before sending desktop input.")
        }
        const desktopObs = observation
        // Validate pixel bounds before dispatching any input
        for (const action of params.actions) {
          if (("element_token" in action && action.element_token !== undefined) ||
              ("element_index" in action && action.element_index !== undefined)) {
            throw new ComputerUseError("STALE_OBSERVATION", "Window controls require a current window observation.")
          }
          if ("x" in action && typeof action.x === "number" && typeof action.y === "number" && action.scope === "desktop") {
            if (action.x >= desktopObs.width || action.y >= desktopObs.height) {
              throw new ComputerUseError("COMPUTER_INPUT_OUT_OF_BOUNDS", "Desktop coordinate is outside observed bounds.", {
                point: { x: action.x, y: action.y },
                width: desktopObs.width,
                height: desktopObs.height,
              })
            }
          }
          if (action.kind === "drag" && action.scope === "desktop") {
            for (const pt of [action.from, action.to]) {
              if (pt.x >= desktopObs.width || pt.y >= desktopObs.height) {
                throw new ComputerUseError("COMPUTER_INPUT_OUT_OF_BOUNDS", "Desktop drag coordinate is outside bounds.", {
                  point: pt,
                  width: desktopObs.width,
                  height: desktopObs.height,
                })
              }
            }
          }
        }
      } else if (hasWindowAction) {
        if (observation?.kind !== "window") {
          throw new ComputerUseError("STALE_OBSERVATION", "Observe the target window before acting on it.")
        }
        target = observation.target
        actions = params.actions.map((action, index) => bindWindowAction(action, index, observation))
      }

      const targetKey = target ? windowKey(target.pid, target.windowId) : undefined
      if ((targetKey || hasDesktopAction) && observation && !versions.current(targetKey ?? "desktop", observation.version)) {
        this.invalidateObservations(entry)
        throw new ComputerUseError("STALE_OBSERVATION", "Another operation changed this target. Observe again before acting.")
      }

      // Enforce Self-Control Prevention + Sensitive App Denylist across ALL actions in the group BEFORE execution
      const rawWindows = await this.backend.listWindows({ onScreenOnly: false })
      signal.throwIfAborted()
      const discovered: DiscoveredWindow[] = rawWindows.map((w) => ({
        ...w,
        window_kind: classifyWindowKind(w.app_name),
      }))
      if (target && !discovered.some((win) => win.pid === target.pid && win.window_id === target.windowId)) {
        this.invalidateObservations(entry)
        throw new ComputerUseError("STALE_OBSERVATION", "The observed window is no longer available. Discover it again.")
      }
      for (const action of actions) {
        if ("pid" in action && typeof action.pid === "number") {
          const match = discovered.find(
            (w) => w.pid === action.pid && (!("window_id" in action) || action.window_id === undefined || w.window_id === action.window_id),
          )
          assertWindowAllowed({ pid: action.pid, appName: match?.app_name, title: match?.title }, config)
        }
        if (action.kind === "launch_app") {
          assertWindowAllowed({ appName: action.app }, config)
        }
        if ("scope" in action && action.scope === "desktop") {
          if ("x" in action && typeof action.x === "number" && typeof action.y === "number") {
            assertDesktopPointAllowed({ x: action.x, y: action.y }, discovered, config)
          }
          if (action.kind === "drag") {
            assertDesktopPointAllowed(action.from, discovered, config)
            assertDesktopPointAllowed(action.to, discovered, config)
          }
        }
      }

      const completed: Array<{ index: number; kind: ComputerAction["kind"]; detail: Record<string, unknown> }> = []
      let failed: { index: number; kind: ComputerAction["kind"]; code: string; message: string } | undefined

      // Only a successful readback can issue a new handle. Keep the old
      // tree for a diff, but never reuse its controls after dispatch.
      await versions.dispatch({
        windows: rawWindows,
        desktop: hasDesktopAction,
        target: targetKey,
        closingPid: actions.some((action) => action.kind === "close_app") ? target?.pid : undefined,
      })
      signal.throwIfAborted()
      entry.observation = undefined
      for (const [index, action] of actions.entries()) {
        if (signal.aborted) {
          failed = { index, kind: action.kind, code: "COMPUTER_RUN_REVOKED", message: "Control ended before dispatch." }
          break
        }
        try {
          const detail = await this.backend.executeAction({ sessionId: entry.sessionId, action })
          completed.push({ index, kind: action.kind, detail })
        } catch (error) {
          const normalized = normalizeComputerError(error)
          failed = { index, kind: action.kind, code: normalized.code, message: normalized.message }
          break
        }
      }

      let postObserveHeader: Record<string, unknown> | undefined
      let postObserveError: { code: string; message: string } | undefined
      let postObserveBody = ""
      let postObserveAttachment:
        | { type: "file"; mime: string; filename: string; url: string }
        | undefined

      if (!signal.aborted && params.return_observe !== "none" && target) {
        try {
          const postState = await this.backend.getWindowState({
            sessionId: entry.sessionId,
            pid: target.pid,
            windowId: target.windowId,
            includeScreenshot: params.return_observe === "screenshot",
          })
          signal.throwIfAborted()
          if (!postState.elements.length && !postState.screenshotBase64) {
            const windows = await this.backend.listWindows({ pid: target.pid })
            signal.throwIfAborted()
            const current = windows.find((win) => win.pid === target.pid && win.window_id === target.windowId)
            this.validateWindowObservation(entry, current, postState)
          }
          const key = windowKey(target.pid, target.windowId)
          const previous = entry.windowTrees.get(key)
          const coverage = observationCoverage(postState)
          const diffResult = computeAccessibilityDiff(previous, postState.tree_markdown, {
            forceFull: params.return_observe === "tree" || Boolean(coverage),
          })
          const nextSnapshotId = `wsnap_${++snapshotSeq}_${crypto
            .createHash("sha256")
            .update(key)
            .update("\0")
            .update(postState.tree_markdown)
            .digest("hex")
            .slice(0, 8)}`
          const stored = postState.screenshotBase64
            ? await persistScreenshot(postState.screenshotBase64, signal)
            : undefined
          const version = await versions.observe(key)
          signal.throwIfAborted()
          if (coverage) entry.windowTrees.delete(key)
          else entry.windowTrees.set(key, postState.tree_markdown)
          entry.observation = {
            kind: "window",
            version,
            snapshotId: nextSnapshotId,
            target: { ...target, appName: postState.app_name || target.appName, title: postState.title || target.title },
            elements: postState.elements,
          }

          postObserveAttachment = stored?.attachment

          postObserveHeader = {
            pid: target.pid,
            window_id: target.windowId,
            snapshot_id: nextSnapshotId,
            snapshot_kind: diffResult.kind,
            ...(coverage ? { coverage } : {}),
            element_count: postState.elementCount,
            elements_sample: postState.elements.slice(0, WINDOW_CONTROL_SAMPLE_LIMIT),
            ...(stored ? { screenshot: { attachmentUrl: stored.attachment.url, sha: stored.sha, width: stored.width, height: stored.height } } : {}),
          }
          postObserveBody = wrapUntrustedDesktopContent({
            appName: postState.app_name || target.appName,
            pid: target.pid,
            windowId: target.windowId,
            kind: `ax_${diffResult.kind}`,
            body: diffResult.content,
          })
        } catch (error) {
          if (!signal.aborted) {
            // A failed readback must not turn an already dispatched action into a retry.
            this.invalidateObservations(entry)
            const failure = normalizeComputerError(error)
            postObserveError = { code: failure.code, message: failure.message }
          }
        }
      }

      const receipt = {
        ok: !failed,
        session_id: entry.sessionId,
        completed_actions: completed,
        ...(failed ? { failed_action: failed } : {}),
        ...(postObserveHeader ? { observe: postObserveHeader } : {}),
        ...(postObserveError ? { observe_error: postObserveError } : {}),
      }
      const output = postObserveBody
        ? `${JSON.stringify(receipt)}\n\n${postObserveBody}`
        : JSON.stringify(receipt, null, 2)

      return {
        title: failed
          ? `Computer act failed at step ${failed.index + 1} (${failed.kind})`
          : `Computer act completed (${completed.length} actions)`,
        output,
        ...(postObserveAttachment ? { attachments: [postObserveAttachment] } : {}),
        metadata: {
          ok: !failed,
          computer: {
            ...this.toStatus(entry),
            completedCount: completed.length,
            ...(postObserveHeader ? { snapshotId: postObserveHeader.snapshot_id } : {}),
            ...(postObserveError ? { observeError: postObserveError } : {}),
            ...(failed ? { failed } : {}),
          },
        },
      }
    }), entry.sessionId)
  }

  private resolveEntry(sessionOrOwnerID: string, computerID?: string): ComputerSessionEntry {
    const current = this.owners.get(sessionOrOwnerID)?.session
    if (computerID && current && current.sessionId !== computerID) {
      throw new ComputerUseError("COMPUTER_SESSION_IDENTITY_MISMATCH", "The computer session has been replaced.")
    }
    if (current) return current
    if (!computerID) {
      for (const owner of this.owners.values()) {
        if (owner.session?.sessionId === sessionOrOwnerID) return owner.session
      }
    }
    throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", `No active Computer session for ${sessionOrOwnerID}.`)
  }

  listStatuses(): ComputerOwnershipStatus[] {
    return [...this.owners.values()].flatMap(({ session }) => session ? [this.toStatus(session)] : [])
  }

  // Host / Overlay ownership routes
  statusForConversation(sessionOrOwnerID: string, computerID?: string): ComputerOwnershipStatus {
    return this.toStatus(this.resolveEntry(sessionOrOwnerID, computerID))
  }

  async takeover(sessionOrOwnerID: string, computerID?: string): Promise<ComputerOwnershipStatus> {
    const entry = this.resolveEntry(sessionOrOwnerID, computerID)
    entry.ownership = "human"
    this.revoke(entry, "Human took over desktop control.")
    this.recordOwnershipEvent(entry)
    return this.toStatus(entry, { desktopPreserved: true })
  }

  returnControl(sessionOrOwnerID: string, computerID?: string): ComputerOwnershipStatus {
    const entry = this.resolveEntry(sessionOrOwnerID, computerID)
    if (entry.ownership === "agent") {
      throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "Computer automation already owns the session.")
    }
    entry.ownership = "agent"
    entry.abortController = new AbortController()
    this.recordOwnershipEvent(entry)
    return this.toStatus(entry)
  }

  async disposeConversation(ownerSessionID: string): Promise<void> {
    const owner = this.owners.get(ownerSessionID)
    if (!owner) return
    if (owner.closing) return owner.closing
    const reason = "Computer conversation disposed."
    const entry = owner.session
    if (entry) owner.cleanupID = entry.sessionId
    owner.session = undefined
    owner.controller.abort(new ComputerUseError("COMPUTER_RUN_REVOKED", reason))
    if (entry) this.revoke(entry, reason)
    owner.closing = Promise.allSettled(owner.operations.keys()).then(async () => {
      await this.finishCleanup(owner)
      this.owners.delete(ownerSessionID)
    }).finally(() => { owner.closing = undefined })
    return owner.closing
  }

  disposeAll(): Promise<void> {
    this.shutdown ??= this.releaseDriver().catch(error => { this.shutdown = undefined; throw error })
    return this.shutdown
  }

  private async releaseDriver(): Promise<void> {
    const results = await Promise.allSettled([...this.owners.keys()].map((owner) => this.disposeConversation(owner)))
    const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason)
    if (errors.length) throw new AggregateError(errors, "Failed to end computer sessions")
    await this.backend.dispose()
  }
}

export const getComputerUseService = createInstanceState(
  () => new ComputerUseService(),
  (service) => service.disposeAll(),
  "computer-use",
)
