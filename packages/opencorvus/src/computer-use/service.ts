import crypto, { randomUUID } from "node:crypto"
import { PNG } from "pngjs"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { createInstanceState } from "@/project/instance-state"
import { AttachmentStore } from "@/storage/attachment-store"
import { SessionEventLog } from "@/session/event-log"
import { builtinGuidance } from "@/skill/builtin-guidance"
import { withKeyedLock } from "@/util/lock"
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
  computeAxTreeDiff,
  computeWindowOcclusion,
  evaluateWindowPolicy,
  wrapUntrustedDesktopContent,
} from "./safety"
import { NativeCuaComputerBackend, type ComputerBackend, type RawWindowRecord, type RawWindowState } from "./backend"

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

interface WindowSnapshotRecord {
  snapshotId: string
  pid: number
  windowId: number
  appName: string
  title: string
  treeMarkdown: string
  at: number
}

interface DesktopObservationRecord {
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
  latestWindowSnapshots: Map<string, WindowSnapshotRecord>
  latestSnapshotId?: string
  latestDesktopObservation?: DesktopObservationRecord
  activeTarget?: { pid: number; windowId: number; appName: string; title: string }
  freshObservationRequired: boolean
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

const desktopLock = new Map<string, Promise<unknown>>()
let snapshotSeq = 0

function windowKey(pid: number, windowId: number): string {
  return `${pid}:${windowId}`
}

async function resolveComputerConfig(override?: Config.Info): Promise<ComputerUseConfig> {
  const cfg = override ?? (await Config.get().catch(() => ({}) as Config.Info))
  const raw = (cfg as { computer?: unknown }).computer
  if (!raw || typeof raw !== "object") return { ...DEFAULT_COMPUTER_USE_CONFIG }
  return ComputerUseConfigSchema.parse(raw)
}

async function persistPng(base64: string, label: string): Promise<{
  url: string
  sha: string
  filename: string
  width: number
  height: number
}> {
  const bytes = Buffer.from(base64, "base64")
  const image = PNG.sync.read(bytes)
  const sha = crypto.createHash("sha256").update(bytes).digest("hex")
  const ref = await AttachmentStore.write(Instance.project.id, bytes, "image/png", `${label}.png`)
  return {
    url: ref.url,
    sha,
    filename: ref.filename ?? `${label}.png`,
    width: image.width,
    height: image.height,
  }
}

export class ComputerUseService {
  private readonly sessions = new Map<string, ComputerSessionEntry>()
  private readonly ownerToSession = new Map<string, string>()

  constructor(private readonly backend: ComputerBackend = new NativeCuaComputerBackend()) {}

  private assertEnabled(config: ComputerUseConfig): void {
    if (!config.enabled) {
      throw new ComputerUseError("COMPUTER_DISABLED", "Built-in Computer Use is disabled by config.computer.enabled.")
    }
  }

  private requireSession(ownerSessionID: string, sessionId: string): ComputerSessionEntry {
    const entry = this.sessions.get(sessionId)
    if (!entry || entry.ownerSessionID !== ownerSessionID) {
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
    entry.latestSnapshotId = undefined
    entry.latestDesktopObservation = undefined
    entry.latestWindowSnapshots.clear()
    entry.freshObservationRequired = true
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
          freshObservationRequired: entry.freshObservationRequired,
          ...(entry.activeTarget ? { activeTarget: entry.activeTarget } : {}),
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
      ...(entry.activeTarget ? { activeTarget: entry.activeTarget } : {}),
      ...(extras?.desktopPreserved ? { desktopPreserved: true as const } : {}),
      ...(entry.ownership === "agent" && entry.freshObservationRequired ? { freshObservationRequired: true as const } : {}),
    }
  }

  async session(
    ownerSessionID: string,
    input: ComputerSessionParams,
    options?: { config?: Config.Info },
  ): Promise<ComputerToolResult> {
    const params = ComputerSessionParamsSchema.parse(input)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

    if (params.action === "health") {
      const report = await this.backend.healthReport()
      return {
        title: "Computer driver health report",
        output: JSON.stringify(report, null, 2),
        metadata: { computer: { health: report } },
      }
    }

    if (params.action === "attach") {
      const existingId = this.ownerToSession.get(ownerSessionID)
      if (existingId && this.sessions.has(existingId)) {
        const existing = this.sessions.get(existingId)!
        this.assertAgentOwned(existing)
        return {
          title: `Computer session attached (${existing.effectiveScope})`,
          output: JSON.stringify(
            { ...this.toStatus(existing), instructions: builtinGuidance("computer-use") },
            null,
            2,
          ),
          metadata: { computer: this.toStatus(existing) },
        }
      }

      const captureScope = params.capture_scope ?? config.default_capture_scope
      const agentCursor = params.agent_cursor ?? config.agent_cursor
      const sessionId = `cs_${randomUUID().slice(0, 10)}`
      const started = await this.backend.startSession({
        sessionId,
        captureScope,
        agentCursor,
      })
      const entry: ComputerSessionEntry = {
        sessionId,
        ownerSessionID,
        captureScope,
        effectiveScope: started.effectiveScope,
        desktopUnlocked: started.desktopUnlocked,
        driverVersion: started.driverVersion,
        ownership: "agent",
        abortController: new AbortController(),
        latestWindowSnapshots: new Map(),
        freshObservationRequired: true,
      }
      this.sessions.set(sessionId, entry)
      this.ownerToSession.set(ownerSessionID, sessionId)
      this.recordOwnershipEvent(entry)

      return {
        title: `Computer session attached (${entry.effectiveScope})`,
        output: JSON.stringify(
          {
            ...this.toStatus(entry),
            instructions: builtinGuidance("computer-use"),
          },
          null,
          2,
        ),
        metadata: { computer: this.toStatus(entry) },
      }
    }

    const resolvedSessionId = params.session_id ?? this.ownerToSession.get(ownerSessionID)
    if (!resolvedSessionId) {
      throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", "No active Computer session for this conversation.")
    }
    const entry = this.requireSession(ownerSessionID, resolvedSessionId)

    if (params.action === "status") {
      const status = this.toStatus(entry)
      return {
        title: `Computer session status (${status.ownership})`,
        output: JSON.stringify(status, null, 2),
        metadata: { computer: status },
      }
    }

    if (params.action === "escalate_desktop") {
      this.assertAgentOwned(entry)
      if (!params.reason) {
        throw new ComputerUseError("COMPUTER_BACKEND_ERROR", "escalate_desktop requires an explicit `reason`.")
      }
      const escalated = await this.backend.escalateSession({
        sessionId: entry.sessionId,
        reason: params.reason,
        detail: params.detail,
      })
      entry.effectiveScope = escalated.effectiveScope
      entry.desktopUnlocked = escalated.desktopUnlocked
      this.recordOwnershipEvent(entry)
      const status = this.toStatus(entry)
      return {
        title: "Computer session escalated to desktop scope",
        output: JSON.stringify(status, null, 2),
        metadata: { computer: status },
      }
    }

    // destroy
    this.revoke(entry, "Computer session destroyed.")
    await this.backend.endSession(entry.sessionId)
    this.sessions.delete(entry.sessionId)
    if (this.ownerToSession.get(ownerSessionID) === entry.sessionId) {
      this.ownerToSession.delete(ownerSessionID)
    }
    return {
      title: "Computer session destroyed",
      output: JSON.stringify({ session_id: entry.sessionId, destroyed: true }, null, 2),
      metadata: { computer: { sessionId: entry.sessionId, destroyed: true } },
    }
  }

  async discover(
    _ownerSessionID: string,
    input: ComputerDiscoverParams,
    options?: { config?: Config.Info },
  ): Promise<ComputerToolResult> {
    const params = ComputerDiscoverParamsSchema.parse(input)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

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
    const signal = this.operationSignal(entry, options?.signal)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

    return withKeyedLock(desktopLock, "physical-desktop", async () => {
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
        const stored = await persistPng(desktop.screenshotBase64, `computer-desktop-${entry.sessionId}`)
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
        entry.latestDesktopObservation = {
          snapshotId,
          observationDigest: digest,
          displayId: desktop.display_id,
          width: stored.width,
          height: stored.height,
          at: Date.now(),
        }
        entry.latestSnapshotId = snapshotId
        entry.freshObservationRequired = false

        const payload = {
          session_id: entry.sessionId,
          mode: "desktop",
          display_id: desktop.display_id,
          snapshot_id: snapshotId,
          observation_digest: digest,
          width: stored.width,
          height: stored.height,
          screenshot: { attachmentUrl: stored.url, sha: stored.sha },
        }
        return {
          title: `Computer desktop observed (${stored.width}x${stored.height})`,
          output: JSON.stringify(payload, null, 2),
          attachments: [{ type: "file", mime: "image/png", filename: stored.filename, url: stored.url }],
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
        const stored = await persistPng(zoomed.screenshotBase64, `computer-zoom-${params.pid}`)
        signal.throwIfAborted()
        const payload = {
          session_id: entry.sessionId,
          mode: "zoom",
          pid: params.pid,
          window_id: params.window_id,
          width: stored.width,
          height: stored.height,
          from_zoom_hint: "Pass from_zoom: true to computer_act click/type_text to translate zoom coordinates.",
          screenshot: { attachmentUrl: stored.url, sha: stored.sha },
        }
        return {
          title: `Computer zoom (${stored.width}x${stored.height})`,
          output: JSON.stringify(payload, null, 2),
          attachments: [{ type: "file", mime: "image/png", filename: stored.filename, url: stored.url }],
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
      })
      signal.throwIfAborted()
      const appName = state.app_name || targetWindow?.app_name || "unknown"
      const title = state.title || targetWindow?.title || ""
      assertWindowAllowed({ pid: params.pid, appName, title }, config)
      this.validateWindowObservation(entry, targetWindow, state)

      const occlusion = targetWindow
        ? computeWindowOcclusion(targetWindow, discovered)
        : { state: "clear" as const, covered_ratio: 0, covering_windows: [] }

      const key = windowKey(params.pid, params.window_id)
      const previous = entry.latestWindowSnapshots.get(key)
      const diffResult = computeAxTreeDiff(previous?.treeMarkdown, state.tree_markdown, {
        forceFull: !params.diff || Boolean(params.query),
      })

      const snapshotId = `wsnap_${++snapshotSeq}_${crypto
        .createHash("sha256")
        .update(key)
        .update("\0")
        .update(state.tree_markdown)
        .digest("hex")
        .slice(0, 8)}`

      const stored = state.screenshotBase64
        ? await persistPng(state.screenshotBase64, `computer-win-${params.pid}`)
        : undefined
      signal.throwIfAborted()
      entry.latestWindowSnapshots.set(key, {
        snapshotId,
        pid: params.pid,
        windowId: params.window_id,
        appName,
        title,
        treeMarkdown: state.tree_markdown,
        at: Date.now(),
      })
      entry.latestSnapshotId = snapshotId
      entry.activeTarget = { pid: params.pid, windowId: params.window_id, appName, title }
      entry.freshObservationRequired = false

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
        element_count: state.elements.length,
        elements_sample: state.elements.slice(0, 120),
        ...(stored ? { screenshot: { attachmentUrl: stored.url, sha: stored.sha, width: stored.width, height: stored.height } } : {}),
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
        output: `${JSON.stringify(header, null, 2)}\n\n${fencedTree}`,
        ...(stored
          ? { attachments: [{ type: "file", mime: "image/png", filename: stored.filename, url: stored.url }] }
          : {}),
        metadata: { computer: { ...this.toStatus(entry), snapshotId, occlusion } },
      }
    }, undefined, signal)
  }

  async act(
    ownerSessionID: string,
    input: ComputerActParams,
    options?: { config?: Config.Info; signal?: AbortSignal },
  ): Promise<ComputerToolResult> {
    const params = ComputerActParamsSchema.parse(input)
    const entry = this.requireSession(ownerSessionID, params.session_id)
    const signal = this.operationSignal(entry, options?.signal)
    const config = await resolveComputerConfig(options?.config)
    this.assertEnabled(config)

    return withKeyedLock(desktopLock, "physical-desktop", async () => {
      const hasDesktopAction = params.actions.some(
        (action) => "scope" in action && action.scope === "desktop",
      )
      if (hasDesktopAction) {
        if (!entry.desktopUnlocked) {
          throw new ComputerUseError(
            "COMPUTER_DESKTOP_NOT_ESCALATED",
            "Desktop-scope actions require computer_session(action='escalate_desktop') first.",
          )
        }
        const desktopObs = entry.latestDesktopObservation
        if (
          !desktopObs ||
          (params.observation_digest && desktopObs.observationDigest !== params.observation_digest) ||
          (params.snapshot_id && desktopObs.snapshotId !== params.snapshot_id)
        ) {
          throw new ComputerUseError(
            "STALE_OBSERVATION",
            "Desktop action is not bound to the latest exact desktop observation.",
          )
        }
        // Validate pixel bounds before dispatching any input
        for (const action of params.actions) {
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
      } else if (entry.freshObservationRequired && params.actions.some((action) => action.kind !== "launch_app")) {
        throw new ComputerUseError("STALE_OBSERVATION", "Observe the target window before acting on it.")
      } else if (params.snapshot_id && params.snapshot_id !== entry.latestSnapshotId) {
        throw new ComputerUseError(
          "STALE_OBSERVATION",
          `Snapshot ${params.snapshot_id} is stale; latest snapshot is ${entry.latestSnapshotId}. Re-observe before acting.`,
        )
      }

      // Enforce Self-Control Prevention + Sensitive App Denylist across ALL actions in the group BEFORE execution
      const rawWindows = await this.backend.listWindows()
      signal.throwIfAborted()
      const discovered: DiscoveredWindow[] = rawWindows.map((w) => ({
        ...w,
        window_kind: classifyWindowKind(w.app_name),
      }))
      for (const action of params.actions) {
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

      for (const [index, action] of params.actions.entries()) {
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

      // Consume desktop observation after dispatch
      if (hasDesktopAction) entry.latestDesktopObservation = undefined

      let postObserveHeader: Record<string, unknown> | undefined
      let postObserveError: { code: string; message: string } | undefined
      let postObserveBody = ""
      let postObserveAttachment:
        | { type: "file"; mime: string; filename: string; url: string }
        | undefined

      if (!signal.aborted && params.return_observe !== "none" && entry.activeTarget && !hasDesktopAction) {
        try {
          const target = entry.activeTarget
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
          const previous = entry.latestWindowSnapshots.get(key)
          const diffResult = computeAxTreeDiff(previous?.treeMarkdown, postState.tree_markdown, {
            forceFull: params.return_observe === "tree",
          })
          const nextSnapshotId = `wsnap_${++snapshotSeq}_${crypto
            .createHash("sha256")
            .update(key)
            .update("\0")
            .update(postState.tree_markdown)
            .digest("hex")
            .slice(0, 8)}`
          const stored = postState.screenshotBase64
            ? await persistPng(postState.screenshotBase64, `computer-act-${target.pid}`)
            : undefined
          signal.throwIfAborted()
          entry.latestWindowSnapshots.set(key, {
            snapshotId: nextSnapshotId,
            pid: target.pid,
            windowId: target.windowId,
            appName: postState.app_name || target.appName,
            title: postState.title || target.title,
            treeMarkdown: postState.tree_markdown,
            at: Date.now(),
          })
          entry.latestSnapshotId = nextSnapshotId

          if (stored) {
            postObserveAttachment = { type: "file", mime: "image/png", filename: stored.filename, url: stored.url }
          }

          postObserveHeader = {
            snapshot_id: nextSnapshotId,
            snapshot_kind: diffResult.kind,
            element_count: postState.elements.length,
            ...(stored ? { screenshot: { attachmentUrl: stored.url, sha: stored.sha, width: stored.width, height: stored.height } } : {}),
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
        ? `${JSON.stringify(receipt, null, 2)}\n\n${postObserveBody}`
        : JSON.stringify(receipt, null, 2)

      return {
        title: failed
          ? `Computer act failed at step ${failed.index} (${failed.kind})`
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
    }, undefined, signal)
  }

  private resolveEntry(sessionOrOwnerID: string, computerID?: string): ComputerSessionEntry {
    if (computerID) {
      const current = this.ownerToSession.get(sessionOrOwnerID)
      if (!current) {
        throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", "The computer session has ended.")
      }
      if (current !== computerID) {
        throw new ComputerUseError("COMPUTER_SESSION_IDENTITY_MISMATCH", "The computer session has been replaced.")
      }
      return this.requireSession(sessionOrOwnerID, computerID)
    }
    const direct = this.sessions.get(sessionOrOwnerID)
    if (direct) return direct
    const mapped = this.ownerToSession.get(sessionOrOwnerID)
    if (mapped && this.sessions.has(mapped)) return this.sessions.get(mapped)!
    throw new ComputerUseError("COMPUTER_SESSION_NOT_FOUND", `No active Computer session for ${sessionOrOwnerID}.`)
  }

  listStatuses(): ComputerOwnershipStatus[] {
    return [...this.sessions.values()].map((entry) => this.toStatus(entry))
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
    entry.freshObservationRequired = true
    this.recordOwnershipEvent(entry)
    return this.toStatus(entry)
  }

  async disposeConversation(ownerSessionID: string): Promise<void> {
    const id = this.ownerToSession.get(ownerSessionID)
    if (!id) return
    this.ownerToSession.delete(ownerSessionID)
    const entry = this.sessions.get(id)
    this.sessions.delete(id)
    if (!entry) return
    this.revoke(entry, "Computer conversation disposed.")
    await this.backend.endSession(entry.sessionId).catch(() => {})
  }

  async disposeAll(): Promise<void> {
    const entries = [...this.sessions.values()]
    this.sessions.clear()
    this.ownerToSession.clear()
    for (const entry of entries) this.revoke(entry, "Computer service disposed.")
    for (const entry of entries) {
      await this.backend.endSession(entry.sessionId).catch(() => {})
    }
    await this.backend.dispose()
  }
}

export const getComputerUseService = createInstanceState(
  () => new ComputerUseService(),
  (service) => service.disposeAll(),
  "computer-use",
)
