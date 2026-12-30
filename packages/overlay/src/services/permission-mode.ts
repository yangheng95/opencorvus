import type { ConfigGetResponse, SessionConfigUpdateData } from "@opencorvus-ai/sdk"
import { batch, createEffect, createRoot, createSignal } from "solid-js"
import { appStore, type ConfigLoadIssue } from "../store/app"
import { activeSessionID, boardStore } from "../store/board"
import { conversationSessionStore } from "../store/conversation-session"
import { formatErrorSummary } from "../utils/error-details"
import { t } from "../utils/i18n"
import { projectDirectoryKey } from "../utils/project-directory"
import { ApiError, apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import {
  committedConfigFromError, getSessionConfig, patchConfig, patchGlobalConfig, patchSessionConfig,
  sessionConfigRefreshToken, type SessionConfigResponse,
} from "./config"
import { beginConfigSnapshotRead, readConfigSnapshot } from "./config-load"
import { formatErrorDetails, reportError, reportWarning } from "./diagnostics"
import { activeProjectDirectory } from "./project-directory"
import { isRecord } from "./tree/event-identity"

export type PermissionMode = NonNullable<ConfigGetResponse["permission_mode"]>
export type SecurityPreset = NonNullable<ConfigGetResponse["security_preset"]>
export type SandboxMode = NonNullable<NonNullable<ConfigGetResponse["sandbox"]>["mode"]>
export type SecurityScope = "global" | "project" | "session"

export function modeOptions() {
  return [
    { value: "ask", label: t("permissions.mode_ask"), title: t("chat.permission_ask_hint"), tone: "warn" },
    { value: "workspace_auto", label: t("permissions.mode_workspace_auto"), title: t("chat.permission_workspace_auto_hint"), tone: "accent" },
    { value: "full_access", label: t("permissions.mode_full_access"), title: t("chat.permission_full_access_hint"), tone: "bad" },
  ] satisfies { value: PermissionMode; label: string; title: string; tone: "warn" | "accent" | "bad" }[]
}

const presetDefaults = {
  "read-only": { permissionMode: "ask", sandboxMode: "read-only", allowNetwork: false },
  auto: { permissionMode: "workspace_auto", sandboxMode: "workspace-write", allowNetwork: false },
  "full-access": { permissionMode: "full_access", sandboxMode: "full-access", allowNetwork: true },
} satisfies Record<SecurityPreset, Pick<Security, "permissionMode" | "sandboxMode" | "allowNetwork">>

export function presetOptions() {
  const options: { value: SecurityPreset; label: string }[] = [
    { value: "read-only", label: t("permissions.security.read_only") },
    { value: "auto", label: t("permissions.security.auto") },
    { value: "full-access", label: t("permissions.security.full_access") },
  ]
  return options.map(option => ({ ...option, permissionMode: presetDefaults[option.value].permissionMode }))
}

export function sandboxOptions() {
  return [
    { value: "read-only", label: t("permissions.security.read_only") },
    { value: "workspace-write", label: t("permissions.security.workspace_write") },
    { value: "full-access", label: t("permissions.security.full_access") },
  ] satisfies { value: SandboxMode; label: string }[]
}

// Use defaults for descriptions and comparisons only. Never persist them
// as observations or claim an operating-system policy was enforced.
export function sandboxDescription(security: Security) {
  const mode = security.sandboxMode ?? (security.securityPreset && presetDefaults[security.securityPreset].sandboxMode)
  const label = sandboxOptions().find(option => option.value === mode)?.label
  if (security.sandboxMode) return label
  return [t("permissions.security.default"), label].filter(Boolean).join(" · ")
}

export function networkDescription(security: Security) {
  if (security.allowNetwork !== undefined) return networkLabel(security.allowNetwork)
  const inferred = security.allowedDomains?.length ? false : security.securityPreset && presetDefaults[security.securityPreset].allowNetwork
  if (inferred === undefined) return t("permissions.security.default")
  return [t("permissions.security.default"), networkLabel(inferred)].join(" · ")
}

export function networkLabel(value: boolean | undefined) {
  if (value === undefined) return t("permissions.security.default")
  return t(value ? "permissions.security.allowed" : "permissions.security.restricted")
}

// Config responses are sparse. In particular the server can resolve a preset
// without materializing either sandbox field. Keep those defaults distinct.
function projectSecurity(scope: SecurityScope, config: ConfigGetResponse, origin?: SessionConfigResponse["origin"]) {
  const { permission_mode, security_preset, sandbox } = config
  const permissionMode = permission_mode === "ask" || permission_mode === "workspace_auto" || permission_mode === "full_access"
    ? permission_mode : undefined
  return {
    permissionMode,
    securityPreset: security_preset,
    sandboxMode: sandbox?.mode,
    allowNetwork: sandbox?.allow_network,
    allowedDomains: sandbox?.allowed_domains,
    requireKernelIsolation: sandbox?.require_kernel_isolation,
    scope,
    origin,
  }
}

type Security = ReturnType<typeof projectSecurity>

export function securitySummary(security: Security) {
  if (!security) return t("permissions.mode_unavailable_desc")
  return t("permissions.security.summary", {
    scope: scopeLabel(security.scope),
    preset: presetOptions().find(option => option.value === security.securityPreset)?.label ?? t("permissions.security.none"),
    mode: modeOptions().find(option => option.value === security.permissionMode)?.label ?? t("permissions.mode_unavailable"),
    sandbox: sandboxDescription(security),
    network: networkDescription(security),
  })
}

export function scopeLabel(scope: SecurityScope) {
  if (scope === "session") return t("permissions.security.session")
  return t(scope === "project" ? "permissions.security.project" : "permissions.security.global")
}

interface Selection {
  authority: ApiAuthority
  selectionEpoch: number
  activeDirectory: string
  sessionID: string
}

function selection(): Selection {
  return {
    authority: captureApiAuthority(),
    selectionEpoch: boardStore.selectEpoch,
    activeDirectory: activeProjectDirectory().trim(),
    sessionID: activeSessionID().trim(),
  }
}

function isCurrent(target: Selection) {
  return appStore.connected && isApiAuthorityCurrent(target.authority) && target.selectionEpoch === boardStore.selectEpoch &&
    target.activeDirectory === activeProjectDirectory().trim() && target.sessionID === activeSessionID().trim()
}

// The selection service publishes the canonical session only after validating
// its identity. A board row or a successful config GET alone cannot prove eligibility.
export function sessionSecurityEligible(): boolean {
  const id = activeSessionID().trim()
  if (!appStore.connected || !id || boardStore.selectedSource?.kind !== "session" || boardStore.selectedSource.sessionKind === "mission") return false
  const session = conversationSessionStore.sessions.find(row => row.id === id)
  return session?.kind === "assistant" && typeof session.time?.updated === "number" &&
    session.time.archived === undefined && !("parentID" in session && session.parentID) &&
    !!session.directory && projectDirectoryKey(session.directory) === projectDirectoryKey(activeProjectDirectory())
}

export function isManagedWorktreePath(directory: string): boolean {
  const normalized = directory.replaceAll("\\", "/")
  return /\/\.opencorvus\/(?:\.r\/project\/)?worktrees\//i.test(normalized)
}

async function resolveProjectOwnerDirectory(directory: string, authority: ApiAuthority): Promise<string> {
  if (!directory) return ""
  const project = await apiJson<{ worktree: string }>(
    `project/current?directory=${encodeURIComponent(directory)}`, { authority },
  )
  const worktree = project.worktree.trim()
  // The config writer publishes to the active store by exact directory spelling.
  if (worktree && worktree !== "/") {
    return projectDirectoryKey(worktree) === projectDirectoryKey(directory) ? directory : worktree
  }
  if (isManagedWorktreePath(directory)) throw new Error(t("permissions.mode_unavailable_desc"))
  return directory
}

interface SecurityTarget extends Selection {
  ownerDirectory: string
  scope: SecurityScope
}

interface SecurityRead extends SecurityTarget {
  security?: Security
  issue?: ConfigLoadIssue
}

type SecuritySurface = "composer" | "settings"

const [composerOverrideScope, setComposerOverrideScope] = createSignal<Selection & { scope: SecurityScope }>()
const [composerRead, setComposerRead] = createSignal<SecurityRead>()
const [settingsChoice, setSettingsChoice] = createSignal<Selection & { scope: SecurityScope }>()
const [settingsRead, setSettingsRead] = createSignal<SecurityRead>()
let composerReadGeneration = 0
let settingsReadGeneration = 0

export function securityScope(): SecurityScope {
  const target = composerOverrideScope()
  if (target && isCurrent(target) && (target.scope !== "session" || sessionSecurityEligible())) return target.scope
  return activeProjectDirectory().trim() ? "project" : "global"
}

export function settingsSecurityScope(): SecurityScope {
  const target = settingsChoice()
  if (
    target &&
    isCurrent(target) &&
    (target.scope !== "session" || sessionSecurityEligible()) &&
    (target.scope !== "project" || Boolean(activeProjectDirectory().trim()))
  ) {
    return target.scope
  }
  return securityScope()
}

export function selectSecurityScope(scope: SecurityScope) {
  if (!appStore.connected || (scope === "session" && !sessionSecurityEligible()) ||
    (scope === "project" && !activeProjectDirectory().trim())) return
  setSettingsChoice({ ...selection(), scope })
}

export function syncSettingsSecurityScopeToActive() {
  setSettingsChoice(undefined)
}

function surfaceScope(surface: SecuritySurface): SecurityScope {
  return surface === "settings" ? settingsSecurityScope() : securityScope()
}

function currentRead(surface: SecuritySurface = "composer") {
  const result = surface === "settings" ? settingsRead() : composerRead()
  if (result && isCurrent(result) && result.scope === surfaceScope(surface)) return result
}

export function permissionOwnerDirectory() {
  const result = settingsRead() ?? composerRead()
  if (result && isCurrent(result)) return result.ownerDirectory
  const directory = activeProjectDirectory().trim()
  return isManagedWorktreePath(directory) ? "" : directory
}

export function permissionModeIssue() {
  return currentRead("composer")?.issue
}

export function permissionModeLoading() {
  return appStore.connected && !currentRead("composer")
}

export function settingsPermissionModeIssue() {
  return currentRead("settings")?.issue
}

function confirmedSecurityFor(surface: SecuritySurface) {
  if (surfaceScope(surface) === "session" && !sessionSecurityEligible()) return
  return currentRead(surface)?.security
}

export function confirmedSecurity() {
  return confirmedSecurityFor("composer")
}

export function settingsConfirmedSecurity() {
  return confirmedSecurityFor("settings")
}

export function currentPermissionMode(): PermissionMode | undefined {
  return confirmedSecurityFor("composer")?.permissionMode
}

export function settingsPermissionMode(): PermissionMode | undefined {
  return confirmedSecurityFor("settings")?.permissionMode
}

function projectPath(directory: string) {
  return `config?directory=${encodeURIComponent(directory)}`
}

export function securityOrigin(origin: Security["origin"], key: "security_preset" | "permission_mode" | "mode" | "allow_network") {
  if (!origin) return
  if (key === "mode" || key === "allow_network") return isRecord(origin.sandbox) ? origin.sandbox[key] : undefined
  return origin[key]
}

function sessionOverrides(origin: Security["origin"]) {
  return securityOrigin(origin, "security_preset") === "session" || securityOrigin(origin, "permission_mode") === "session" ||
    securityOrigin(origin, "mode") === "session"
}

export function shouldDeferUnloadedPermissionRead(state: {
  reload: boolean
  hasConfig: boolean
  hasIssue: boolean
}): boolean {
  return !state.reload && !state.hasConfig && !state.hasIssue
}

async function refreshSurfacePermissionMode(
  surface: SecuritySurface,
  { reload = false } = {},
): Promise<void> {
  const generation = surface === "settings" ? ++settingsReadGeneration : ++composerReadGeneration
  const isCurrentGen = () =>
    generation === (surface === "settings" ? settingsReadGeneration : composerReadGeneration)
  const writeRead = (next: SecurityRead | undefined) => {
    if (surface === "settings") setSettingsRead(next)
    else setComposerRead(next)
  }
  if (!appStore.connected) {
    writeRead(undefined)
    return
  }
  const context = selection()
  const { authority, activeDirectory, sessionID } = context
  const scope = surfaceScope(surface)
  const eligible = sessionSecurityEligible()
  const explicit = surface === "settings" ? settingsChoice() : composerOverrideScope()
  const owns = () => isCurrentGen() && isCurrent(context) && scope === surfaceScope(surface) &&
    eligible === sessionSecurityEligible()
  let ownerDirectory = isManagedWorktreePath(activeDirectory) ? "" : activeDirectory
  try {
    ownerDirectory = await resolveProjectOwnerDirectory(activeDirectory, authority)
    if (!owns()) return
    const target = { ...context, scope, ownerDirectory }
    // Restore a persisted session override when reopening its conversation.
    // Otherwise project (or global without a project) remains the default.
    if (eligible && (scope === "session" || !explicit || !isCurrent(explicit))) {
      const { config, origin } = await getSessionConfig({ authority, sessionID, directory: activeDirectory })
      if (!owns()) return
      if (scope === "session" || sessionOverrides(origin)) {
        batch(() => {
          writeRead({ ...target, scope: "session", security: projectSecurity("session", config, origin) })
          if (surface === "composer" && scope !== "session") {
            setComposerOverrideScope({ ...context, scope: "session" })
          }
        })
        return
      }
      if (surface === "composer" && composerOverrideScope()?.scope === "session") {
        setComposerOverrideScope(undefined)
      }
    }
    if (scope === "session") {
      writeRead(target)
      return
    }
    const detached = scope === "global" ? !!activeDirectory : ownerDirectory !== activeDirectory
    const path = scope === "global" ? "global/config" : projectPath(ownerDirectory)
    if (detached) {
      const { value, issue } = await readConfigSnapshot(path, authority)
      if (owns()) writeRead({ ...target, issue, security: value && projectSecurity(scope, value) })
      return
    }
    if (reload) await beginConfigSnapshotRead(path, authority, owns).result
    if (!owns()) return
    const issue = appStore.configLoadIssues.find(item => item.resource === "config")
    if (shouldDeferUnloadedPermissionRead({ reload, hasConfig: Boolean(appStore.config), hasIssue: Boolean(issue) })) {
      writeRead(undefined)
      return
    }
    writeRead({ ...target, issue, security: !issue && appStore.config ? projectSecurity(scope, appStore.config) : undefined })
  } catch (cause) {
    if (owns()) writeRead({
      ...context, scope, ownerDirectory,
      issue: { resource: "config", message: formatErrorSummary(cause), cause },
    })
  }
}

export async function refreshPermissionMode(options: { reload?: boolean; surface?: SecuritySurface } = {}): Promise<void> {
  if (options.surface) {
    await refreshSurfacePermissionMode(options.surface, { reload: options.reload })
    return
  }
  await Promise.all([
    refreshSurfacePermissionMode("composer", { reload: options.reload }),
    refreshSurfacePermissionMode("settings", { reload: options.reload }),
  ])
}

createRoot(() => {
  createEffect(() => {
    sessionConfigRefreshToken()
    if (appStore.config) projectSecurity("project", appStore.config)
    void appStore.configLoadIssues.find(issue => issue.resource === "config")
    void securityScope()
    void refreshSurfacePermissionMode("composer")
  })
  createEffect(() => {
    sessionConfigRefreshToken()
    if (appStore.config) projectSecurity("project", appStore.config)
    void appStore.configLoadIssues.find(issue => issue.resource === "config")
    void settingsSecurityScope()
    void refreshSurfacePermissionMode("settings")
  })
})

type SessionPatch = NonNullable<SessionConfigUpdateData["body"]>
type SecurityPatch = Pick<SessionPatch, "security_preset" | "permission_mode"> & {
  sandbox?: NonNullable<SessionPatch["sandbox"]> & { allow_network?: boolean | null }
}
type Setting = "preset" | "authorization" | "sandbox" | "network"

interface Intent extends SecurityTarget {
  generation: number
  setting: Setting
  patch: SecurityPatch
}

interface WriteIssue extends Intent {
  cause: unknown
  message: "permissions.security.overridden" | "permissions.security.session_busy" |
    "permissions.security.save_failed" | "channel.config_saved_with_issues"
}

const [pending, setPending] = createSignal<Intent[]>([])
const [issues, setIssues] = createSignal<WriteIssue[]>([])
let writeGeneration = 0
let writeTail = Promise.resolve()

function ownsTarget(target: SecurityTarget) {
  return isCurrent(target) && target.ownerDirectory === permissionOwnerDirectory() &&
    (target.scope !== "session" || sessionSecurityEligible())
}

function visible(target: SecurityTarget, surface: SecuritySurface = "composer") {
  return target.scope === surfaceScope(surface) && ownsTarget(target)
}

export function pendingSecurity(setting?: Setting, surface: SecuritySurface = "composer") {
  return pending().findLast(intent => visible(intent, surface) && (!setting || intent.setting === setting))
}

export function settingsPendingSecurity(setting?: Setting) {
  return pendingSecurity(setting, "settings")
}

export function settingsSecurityForReset(): Security | undefined {
  const base = confirmedSecurityFor("settings")
  if (!base) return undefined
  let next: Security = { ...base }
  for (const intent of pending()) {
    if (!visible(intent, "settings")) continue
    const { patch } = intent
    if ("security_preset" in patch) next = { ...next, securityPreset: patch.security_preset ?? undefined }
    if ("permission_mode" in patch) next = { ...next, permissionMode: patch.permission_mode ?? undefined }
    if (patch.sandbox && "mode" in patch.sandbox) next = { ...next, sandboxMode: patch.sandbox.mode ?? undefined }
    if (patch.sandbox && "allow_network" in patch.sandbox) {
      next = { ...next, allowNetwork: patch.sandbox.allow_network ?? undefined }
    }
  }
  return next
}

// A click on the still-confirmed value can reverse an in-flight edit. A
// segmented control only emits change events for a different radio value.
export function pendingSecurityChange(setting: Setting, surface: SecuritySurface = "composer") {
  return !!pendingSecurity(setting, surface) || !!pendingSecurity("preset", surface)
}

export function settingsPendingSecurityChange(setting: Setting) {
  return pendingSecurityChange(setting, "settings")
}

export function permissionModeWriteIssue(surface: SecuritySurface = "composer") {
  return issues().find(issue => visible(issue, surface))
}

export function settingsPermissionModeWriteIssue() {
  return permissionModeWriteIssue("settings")
}

export function clearPermissionModeWriteIssue(issue: WriteIssue) {
  setIssues(current => current.filter(item => item.generation !== issue.generation))
}

export function canRetrySecurityWrite(issue: WriteIssue, surface: SecuritySurface = "composer") {
  return issue.message !== "channel.config_saved_with_issues" &&
    issue.message !== "permissions.security.overridden" &&
    visible(issue, surface) &&
    !!confirmedSecurityFor(surface)?.permissionMode &&
    issues().includes(issue)
}

export function retryPermissionModeWrite(issue: WriteIssue, surface: SecuritySurface = "composer") {
  if (!canRetrySecurityWrite(issue, surface)) return
  enqueue(issue, issue.setting, issue.patch, surface)
}

function failureMessage(cause: unknown): WriteIssue["message"] {
  if (cause instanceof ApiError && isRecord(cause.body)) {
    if (cause.status === 409 && cause.body.name === "SessionSecurityTransitionConflict") {
      return "permissions.security.session_busy"
    }
    if (cause.status === 400 && cause.body.name === "ProjectConfigDisabledError") {
      return "permissions.security.overridden"
    }
    // The session route returns these SecurityConflict errors as untyped bad requests.
    if (cause.status === 400 && isRecord(cause.body.data) && (
      cause.body.data.message === "Session security would exceed managed policy" ||
      cause.body.data.message === "Session sandbox conflicts with the server sandbox environment" ||
      (typeof cause.body.data.message === "string" &&
        cause.body.data.message.includes("OPENCORVUS_DISABLE_PROJECT_CONFIG"))
    )) return "permissions.security.overridden"
  }
  return "permissions.security.save_failed"
}

// A preset clears explicit overrides. Sandbox defaults can be omitted in the
// response, but an explicit competing value or a different authorization is observable.
function overridden(patch: SecurityPatch, result: Security) {
  if (patch.security_preset) {
    const expected = presetDefaults[patch.security_preset]
    return result.securityPreset !== patch.security_preset || result.permissionMode !== expected.permissionMode ||
      (result.sandboxMode !== undefined && result.sandboxMode !== expected.sandboxMode) ||
      (result.allowNetwork !== undefined && result.allowNetwork !== expected.allowNetwork)
  }
  if (patch.security_preset === null) return !!result.origin && sessionOverrides(result.origin)
  if (patch.permission_mode) return result.permissionMode !== patch.permission_mode
  if (patch.sandbox?.mode !== undefined) return result.sandboxMode !== patch.sandbox.mode
  return result.allowNetwork !== patch.sandbox?.allow_network
}

async function save(intent: Intent): Promise<Security> {
  const { authority, scope, sessionID, activeDirectory, ownerDirectory, patch } = intent
  if (scope === "session") {
    const { config, origin } = await patchSessionConfig({ authority, sessionID, directory: activeDirectory, diff: patch })
    return projectSecurity(scope, config, origin)
  }
  const options = { authority, ownsResponse: () => ownsTarget(intent) }
  // patchConfig publishes to appStore only for the active directory. A linked
  // worktree's primary owner and global defaults have independent receipts.
  const config = scope === "global" ? await patchGlobalConfig(patch, options) :
    await patchConfig(patch, { ...options, directory: ownerDirectory })
  return projectSecurity(scope, config)
}

function supersededBy(previous: Intent, next: Intent) {
  return isCurrent(next) && previous.scope === next.scope &&
    (previous.setting === next.setting || next.setting === "preset")
}

function recordFailure(intent: Intent, message: WriteIssue["message"], cause: unknown) {
  if (pending().some(next => next.generation > intent.generation && supersededBy(intent, next))) return
  setIssues(current => [...current.filter(issue => issue.generation !== intent.generation), { ...intent, message, cause }])
  const report = message === "permissions.security.save_failed" ? reportError : reportWarning
  report({
    id: `permissions:${intent.scope}:${intent.setting}`,
    title: t("permissions.title"),
    message: t(message),
    details: formatErrorDetails(cause),
  })
}

// The saved scope may be broader than the active configuration. Compare a
// higher-priority read separately, without replacing the selected scope's receipt.
async function effectiveOverride(intent: Intent, saved: Security): Promise<Security | undefined> {
  const { scope, authority, activeDirectory, ownerDirectory, sessionID, patch } = intent
  if (scope === "global" && activeDirectory) {
    const active = beginConfigSnapshotRead(projectPath(activeDirectory), authority, () => isCurrent(intent))
    const snapshot = await active.result
    if (!ownsTarget(intent)) return
    if (patch.security_preset === null) return
    const owner = activeDirectory === ownerDirectory ? snapshot : await readConfigSnapshot(projectPath(ownerDirectory), authority)
    if (owner.issue) throw owner.issue.cause
    const project = projectSecurity("project", owner.value)
    if (overridden(patch, project)) return project
  }
  if (overridden(patch, saved)) return saved
  if (patch.security_preset === null) return
  if (scope !== "session" && ownsTarget(intent) && sessionSecurityEligible()) {
    const { config, origin } = await getSessionConfig({ authority, sessionID, directory: activeDirectory })
    const session = projectSecurity("session", config, origin)
    if (overridden(patch, session)) return session
  }
}

async function runWrite(intent: Intent) {
  if (!ownsTarget(intent)) return
  let security: Security
  try {
    security = await save(intent)
  } catch (cause) {
    if (!ownsTarget(intent)) return
    const committed = intent.scope !== "session" && committedConfigFromError(cause)
    if (!committed) {
      recordFailure(intent, failureMessage(cause), cause)
      return
    }
    security = projectSecurity(intent.scope, committed)
    recordFailure(intent, "channel.config_saved_with_issues", cause)
  }
  if (!ownsTarget(intent)) return
  const { authority, selectionEpoch, activeDirectory, ownerDirectory, sessionID, scope } = intent
  const snapshot: SecurityRead = { authority, selectionEpoch, activeDirectory, ownerDirectory, sessionID, scope, security }
  if (visible(intent, "composer")) {
    ++composerReadGeneration
    setComposerRead(snapshot)
  } else {
    void refreshSurfacePermissionMode("composer")
  }
  if (visible(intent, "settings")) {
    ++settingsReadGeneration
    setSettingsRead(snapshot)
  } else {
    void refreshSurfacePermissionMode("settings")
  }
  try {
    const override = await effectiveOverride(intent, security)
    if (override && ownsTarget(intent)) {
      recordFailure(intent, "permissions.security.overridden", new Error(securitySummary(override)))
    }
  } catch (cause) {
    if (ownsTarget(intent)) recordFailure(intent, "channel.config_saved_with_issues", cause)
  }
}

function enqueue(target: SecurityTarget, setting: Setting, patch: SecurityPatch, surface: SecuritySurface = "composer") {
  if (!visible(target, surface) || !confirmedSecurityFor(surface)?.permissionMode) return
  if (target.scope === "session" && patch.sandbox && "allow_network" in patch.sandbox) return
  const { authority, selectionEpoch, activeDirectory, ownerDirectory, sessionID, scope } = target
  const intent: Intent = {
    authority, selectionEpoch, activeDirectory, ownerDirectory, sessionID, scope,
    generation: ++writeGeneration, setting, patch,
  }
  setIssues(current => current.filter(issue => ownsTarget(issue) && !supersededBy(issue, intent)))
  setPending(current => [...current, intent])
  // Generations retire individual receipts, never an unrelated queued edit.
  writeTail = writeTail.then(() => runWrite(intent)).catch(cause => {
    if (ownsTarget(intent)) recordFailure(intent, failureMessage(cause), cause)
  }).finally(() => setPending(current => current.filter(item => item.generation !== intent.generation)))
}

export function setPermissionMode(mode: PermissionMode, surface: SecuritySurface = "composer") {
  const target = currentRead(surface)
  if (target) enqueue(target, "authorization", { permission_mode: mode }, surface)
}

export function setSecurityPreset(preset: SecurityPreset | null, surface: SecuritySurface = "composer") {
  const target = currentRead(surface)
  if (target) enqueue(target, "preset", {
    security_preset: preset,
    permission_mode: null,
    sandbox: target.scope === "session" ? { mode: null } : { mode: null, allow_network: null },
  }, surface)
}

export function setSandboxMode(mode: SandboxMode, surface: SecuritySurface = "composer") {
  const target = currentRead(surface)
  if (target) enqueue(target, "sandbox", { sandbox: { mode } }, surface)
}

export function setNetworkAccess(allow_network: boolean, surface: SecuritySurface = "composer") {
  const target = currentRead(surface)
  if (target && target.scope !== "session") enqueue(target, "network", { sandbox: { allow_network } }, surface)
}
