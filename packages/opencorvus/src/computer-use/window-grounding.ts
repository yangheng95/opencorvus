import type { ComputerObservation } from "./geometry"
import type { RawWindowRecord, RawWindowState } from "./backend"
import { ComputerUseError, type ComputerAction, type ComputerObserveParams } from "./protocol"

type WindowObservation = Extract<ComputerObservation, { kind: "window" }>

export function observationCoverage(state: RawWindowState, request?: ComputerObserveParams) {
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

export function bindWindowAction(action: ComputerAction, index: number, observation: WindowObservation): ComputerAction {
  if (action.kind === "launch_app" || ("scope" in action && action.scope === "desktop")) return action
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

export function findWindow(windows: RawWindowRecord[], target: WindowObservation["target"]) {
  return windows.find(w => w.pid === target.pid && w.window_id === target.windowId)
}

export function sameFrame(observation: WindowObservation, window: RawWindowRecord) {
  return observation.bounds.width === window.bounds.width && observation.bounds.height === window.bounds.height &&
    observation.target.appName === window.app_name
}
