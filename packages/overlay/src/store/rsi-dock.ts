import { batch, createSignal } from "solid-js"
import type { RsiScope, RsiOverviewResponse } from "../services/rsi-genome"

export type RsiProactiveScenarioId =
  | "crystallize_skill"
  | "distill_expert_squad"
  | "optimize_workflow"
  | "prune_degraded_skill"

export interface RsiProactiveOpportunity {
  id: RsiProactiveScenarioId
  signature: string
  scope: RsiScope
  scopeKey: string
  projectID: string | null
  projectDirectory: string
  metrics: {
    occurrences: number
    signals: number
    frictionCount: number
    pruneCount: number
    skillName?: string
  }
}

export type RsiDockSubTab =
  | "skills"
  | "expert_squads"
  | "generations"
  | "assets"
  | "operations"
  | "friction"
  | "logs"

export interface RsiDockNavigationRequest {
  nonce: number
  projectID?: string | null
  scope?: "global" | "project"
  projectDirectory?: string
  subTab?: RsiDockSubTab
  assetPath?: string
}

export interface RsiDockLiveStatus {
  freshness?: "ready" | "refreshing" | "failed" | "retired"
  stale?: boolean
  error?: unknown
  scope?: "global" | "project"
  reason?: string
  hasRunningOperation: boolean
  hasStagedApproval: boolean
  activeOpportunityCount: number
  updatedAt: number
}

export const RSI_DOCK_DEFAULT_WIDTH = 500
export const RSI_DOCK_MIN_WIDTH = 380
export const RSI_DOCK_MAX_WIDTH = 960

export const RSI_PROACTIVE_BUBBLES_STORAGE_KEY = "opencorvus.rsi.proactive_bubbles"

interface RsiPreferenceStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultRsiStorage(): RsiPreferenceStorage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined
  } catch {
    return undefined
  }
}

export function readRsiProactiveBubblesEnabled(storage = defaultRsiStorage()): boolean {
  try {
    const raw = storage?.getItem(RSI_PROACTIVE_BUBBLES_STORAGE_KEY)
    if (raw === "false") return false
    if (raw === "true") return true
  } catch {}
  return true
}

export function writeRsiProactiveBubblesEnabled(enabled: boolean, storage = defaultRsiStorage()): void {
  try {
    storage?.setItem(RSI_PROACTIVE_BUBBLES_STORAGE_KEY, enabled ? "true" : "false")
  } catch {}
}

const [rsiDockOpen, setRsiDockOpenSignal] = createSignal(false)
const [rsiDockExpanded, setRsiDockExpandedSignal] = createSignal(false)
const [rsiDockWidth, setRsiDockWidthSignal] = createSignal<number>(RSI_DOCK_DEFAULT_WIDTH)
const [rsiDockNavigation, setRsiDockNavigationSignal] = createSignal<RsiDockNavigationRequest | null>(null)
const [rsiProactiveBubblesEnabled, setRsiProactiveBubblesEnabledSignal] = createSignal(
  readRsiProactiveBubblesEnabled(),
)
export interface RsiDockProjection {
  authorityRevision: number
  gatewayInstanceID: string
  directoryKey: string
  scopeKey: string
  data: RsiOverviewResponse
  status: Omit<RsiDockLiveStatus, "activeOpportunityCount">
  opportunities: RsiProactiveOpportunity[]
}

export type RsiOverviewState =
  | { status: "retired" }
  | { status: "refreshing"; owner: string; stale?: RsiDockProjection }
  | { status: "failed"; owner: string; error: unknown; stale?: RsiDockProjection }
  | { status: "ready"; owner: string; projection: RsiDockProjection }

export const [rsiOverviewState, setRsiOverviewState] = createSignal<RsiOverviewState>({ status: "retired" })
export const [rsiDockScope, setRsiDockScope] = createSignal<RsiScope>("global")
const [rsiOverviewRevision, setRsiOverviewRevision] = createSignal(0)
export { rsiOverviewRevision }
export function refreshRsiOverview() {
  setRsiOverviewRevision(n => n + 1)
}

let navigationNonce = 0

export {
  rsiDockOpen,
  rsiDockExpanded,
  rsiDockWidth,
  rsiDockNavigation,
  rsiProactiveBubblesEnabled,
}

export function clampRsiDockWidth(width: number, scale = 1): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const min = Math.round(RSI_DOCK_MIN_WIDTH * safeScale)
  const max = Math.round(RSI_DOCK_MAX_WIDTH * safeScale)
  if (!Number.isFinite(width) || width <= 0) return Math.round(RSI_DOCK_DEFAULT_WIDTH * safeScale)
  return Math.max(min, Math.min(max, Math.round(width)))
}

export function setRsiDockOpenState(open: boolean): void {
  batch(() => {
    setRsiDockOpenSignal(open)
    if (!open) setRsiDockExpandedSignal(false)
  })
}

export function setRsiDockExpanded(expanded: boolean): void {
  batch(() => {
    if (expanded) setRsiDockOpenSignal(true)
    setRsiDockExpandedSignal(expanded)
  })
}

export function setRsiDockWidth(width: number): void {
  if (!Number.isFinite(width) || width <= 0) return
  setRsiDockWidthSignal(Math.round(width))
}

export function setRsiDockNavigation(request: Omit<RsiDockNavigationRequest, "nonce">): void {
  navigationNonce += 1
  if (request.scope) setRsiDockScope(request.scope)
  setRsiDockNavigationSignal({ ...request, nonce: navigationNonce })
}

export function setRsiProactiveBubblesEnabled(enabled: boolean): void {
  writeRsiProactiveBubblesEnabled(enabled)
  setRsiProactiveBubblesEnabledSignal(enabled)
}
