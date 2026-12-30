import { createComputed, createSignal, on, onCleanup } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../../../services/api"
import { setUnsavedExitGuardState } from "../../../services/unsaved-exit-guard"
import { configDraftMergePatch } from "../../../services/config"
import {
  buildMcpAddRequest, formatMcpArguments, type McpAddRequest, type McpArgumentQuoteError, type McpDefinition,
  type readMcpConfiguration, type RemoteMcpCredentialType, type RemoteMcpTransport,
} from "../../../services/mcp"
import type { ResourceScope } from "./scope"

type McpInventory = Awaited<ReturnType<typeof readMcpConfiguration>>
type McpProperty = { key: string; value: string; storedKey?: string }

export interface McpForm {
  editingOriginalName?: string
  original?: McpDefinition
  properties: readonly McpProperty[]
  retainedProperties?: Partial<Record<"remote" | "local", readonly McpProperty[]>>
  name: string
  type: "remote" | "local"
  transport: RemoteMcpTransport
  url: string
  credentialType: RemoteMcpCredentialType
  credentialName: string
  credentialSecret: string
  command: string
  args: string
}

const emptyForm: Readonly<McpForm> = Object.freeze({
  properties: [],
  name: "",
  type: "remote",
  transport: "streamable-http",
  url: "",
  credentialType: "none",
  credentialName: "",
  credentialSecret: "",
  command: "",
  args: "",
})

export function hydrateMcpDraft(name: string, original: McpDefinition): McpForm {
  const fields = original.type === "local" ? original.environment : original.headers
  const properties = Object.entries(fields ?? {}).map(([key, value]) =>
    value === "<redacted>" || (original.type === "remote" && value)
      ? { key, value: "", storedKey: key } : { key, value },
  )
  const base = { ...emptyForm, name, editingOriginalName: name, original, properties }
  if (original.type === "local") {
    return { ...base, type: "local", command: original.command[0], args: formatMcpArguments(original.command.slice(1)) }
  }
  return {
    ...base, type: "remote", transport: original.transport, url: original.url,
    credentialType: original.credential?.type ?? "none",
    credentialName: original.credential && "name" in original.credential ? original.credential.name : "",
  }
}

function isUnmodifiedMcpEditDraft(form: Readonly<McpForm>): boolean {
  if (form.editingOriginalName === undefined || !form.original) return false
  const baseline = hydrateMcpDraft(form.editingOriginalName, form.original)
  if (
    form.name !== baseline.name ||
    form.type !== baseline.type ||
    form.transport !== baseline.transport ||
    form.url !== baseline.url ||
    form.credentialType !== baseline.credentialType ||
    form.credentialName !== baseline.credentialName ||
    form.credentialSecret !== baseline.credentialSecret ||
    form.command !== baseline.command ||
    form.args !== baseline.args ||
    form.properties.length !== baseline.properties.length
  ) {
    return false
  }
  return form.properties.every((row, index) => {
    const base = baseline.properties[index]!
    return row.key === base.key && row.value === base.value && row.storedKey === base.storedKey
  })
}

export function mcpNameAvailable(form: Readonly<McpForm>, names: readonly string[]) {
  const name = form.name.trim()
  return name === form.editingOriginalName || !names.includes(name)
}

// Static credentials are bound to both the exact server name and URL in the user auth store.
export function canKeepMcpCredential(form: Readonly<McpForm>) {
  const original = form.original
  if (original?.type !== "remote" || !original.credential) return false
  return form.name.trim() === form.editingOriginalName && original.url === form.url.trim() &&
    original.credential.type === form.credentialType &&
    (original.credential.type === "bearer" || original.credential.name === form.credentialName.trim())
}

export function canKeepMcpProperty(form: Readonly<McpForm>, row: McpProperty) {
  if (!row.storedKey || form.name.trim() !== form.editingOriginalName || row.storedKey !== row.key.trim()) return false
  if (form.original?.type !== "remote") return true
  if (form.credentialSecret) return false // POST /mcp replaces the entire definition.
  return URL.canParse(form.url) && URL.canParse(form.original.url) &&
    new URL(form.url).origin === new URL(form.original.url).origin
}

const MCP_HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export type McpPropertyKeyError = "missing-key" | "duplicate-key" | "invalid-header-name"

export function validateMcpPropertyKeys(form: Readonly<McpForm>): Map<number, McpPropertyKeyError> {
  const errors = new Map<number, McpPropertyKeyError>()
  const seen = new Map<string, number>()
  for (let index = 0; index < form.properties.length; index++) {
    const rawKey = form.properties[index]!.key.trim()
    if (!rawKey) {
      errors.set(index, "missing-key")
      continue
    }
    if (form.type === "remote" && !MCP_HTTP_HEADER_NAME_RE.test(rawKey)) {
      errors.set(index, "invalid-header-name")
      continue
    }
    const normalized = form.type === "remote" ? rawKey.toLowerCase() : rawKey
    if (seen.has(normalized)) {
      errors.set(seen.get(normalized)!, "duplicate-key")
      errors.set(index, "duplicate-key")
    } else {
      seen.set(normalized, index)
    }
  }
  return errors
}

export function mcpCredentialHeaderError(form: Readonly<McpForm>): McpPropertyKeyError | undefined {
  if (form.type !== "remote" || form.credentialType !== "header") return
  const name = form.credentialName.trim()
  if (!name) return "missing-key"
  if (!MCP_HTTP_HEADER_NAME_RE.test(name)) return "invalid-header-name"
  if (form.properties.some(row => row.key.trim().toLowerCase() === name.toLowerCase())) return "duplicate-key"
}

export function mcpPropertyValueRequired(form: Readonly<McpForm>, row: McpProperty) {
  return Boolean(row.storedKey && !row.value.trim() && !canKeepMcpProperty(form, row))
}

export function mcpPropertiesValid(form: Readonly<McpForm>) {
  if (mcpCredentialHeaderError(form) || validateMcpPropertyKeys(form).size > 0) return false
  for (const row of form.properties) {
    if (mcpPropertyValueRequired(form, row)) return false
  }
  return true
}

function containsMask(value: unknown): boolean {
  if (typeof value === "string") return /<redacted>|%3credacted%3e/i.test(value)
  return Boolean(value && typeof value === "object" && Object.values(value).some(containsMask))
}

/** Rename the definition and any project assignments in a single merge patch. */
function renamedAssignments(inventory: McpInventory, previous: string, name: string) {
  const assignments: NonNullable<McpInventory["primary_assistant_capabilities"]> = {}
  for (const role of ["chat", "work"] as const) {
    const current = inventory.primary_assistant_capabilities?.[role]?.mcp_servers
    if (!current) continue
    for (const field of ["enabled", "disabled"] as const) {
      const refs = current[field]
      if (!refs?.includes(previous)) continue
      const section = assignments[role] ??= { mcp_servers: {} }
      section.mcp_servers[field] = refs.map(ref => ref === previous ? name : ref)
    }
  }
  return assignments
}

export function buildMcpSubmission(form: Readonly<McpForm>, inventory: McpInventory) {
  const name = form.name.trim()
  const previous = form.editingOriginalName
  if (!mcpNameAvailable(form, Object.keys(inventory.mcp ?? {}))) return { kind: "duplicate-name" } as const
  if (previous && JSON.stringify(inventory.mcp?.[previous]) !== JSON.stringify(form.original))
    return { kind: "changed" } as const
  if (!mcpPropertiesValid(form)) return { kind: "invalid-properties" } as const
  const keepCredential = canKeepMcpCredential(form) && !form.credentialSecret
  const request = buildMcpAddRequest({
    ...form, name, credentialType: keepCredential ? "none" : form.credentialType,
  })
  const original = form.original
  const stored = original?.type === "local" ? original.environment : original?.headers
  const values = Object.fromEntries(form.properties.map(row => [
    row.key.trim(), !row.value && canKeepMcpProperty(form, row) ? stored[row.storedKey] : row.value,
  ]))
  const config = request.config
  if (config.type === "local") {
    if (form.properties.length || original?.type === "local" && original.environment) config.environment = values
  } else {
    if (form.properties.length || original?.type === "remote" && original.headers) config.headers = values
  }
  const next: McpDefinition = { ...original, ...config }
  if (!original || request.credentialSecret) {
    // The auth store cannot move secrets between names as part of a config mutation.
    if ((previous && previous !== name) || containsMask(next)) return { kind: "replacement-required" } as const
    const add: McpAddRequest = { ...request, config: next }
    return { kind: "configure", request: add } as const
  }
  if (previous !== name && original.type === "remote" && original.credential)
    return { kind: "replacement-required" } as const
  const patch = configDraftMergePatch(
    { mcp: { [previous]: original } },
    { mcp: { [name]: next } },
  )
  if (containsMask(patch)) return { kind: "replacement-required" } as const
  if (previous !== name && patch) {
    const assignments = renamedAssignments(inventory, previous, name)
    if (Object.keys(assignments).length) patch.primary_assistant_capabilities = assignments
  }
  return { kind: "patch", patch } as const
}

export function isMcpFormDirty(form: Readonly<McpForm>): boolean {
  if (form.original) {
    const baseline = hydrateMcpDraft(form.editingOriginalName ?? "", form.original)
    if (
      form.name !== baseline.name ||
      form.type !== baseline.type ||
      form.transport !== baseline.transport ||
      form.url !== baseline.url ||
      form.credentialType !== baseline.credentialType ||
      form.credentialName !== baseline.credentialName ||
      form.credentialSecret !== baseline.credentialSecret ||
      form.command !== baseline.command ||
      form.args !== baseline.args ||
      form.properties.length !== baseline.properties.length
    ) {
      return true
    }
    return form.properties.some((row, index) => {
      const base = baseline.properties[index]
      return !base || row.key !== base.key || row.value !== base.value || row.storedKey !== base.storedKey
    })
  }
  const inactiveType = form.type === "remote" ? "local" : "remote"
  const retainedInactive = form.retainedProperties?.[inactiveType] ?? []
  return Boolean(
    form.name.trim() ||
    form.url.trim() ||
    form.command.trim() ||
    form.args.trim() ||
    form.credentialName.trim() ||
    form.credentialSecret ||
    form.credentialType !== "none" ||
    form.properties.some((row) => row.key.trim() || row.value.trim()) ||
    retainedInactive.some((row) => row.key.trim() || row.value.trim()),
  )
}

// The form is the in-memory draft. Tab departure retains it, while a
// matching receipt can retire it even after the original panel unmounts.
type Draft = { key: string; form: Readonly<McpForm>; open: boolean }
const [drafts, setDraftsRaw] = createSignal(new Map<string, Draft>())

function syncMcpDraftExitGuard(current: ReadonlyMap<string, Draft>): void {
  let dirty = false
  for (const entry of current.values()) {
    if (isMcpFormDirty(entry.form)) {
      dirty = true
      break
    }
  }
  setUnsavedExitGuardState("settings:mcp-form", dirty)
}

function setDrafts(next: Map<string, Draft> | ((previous: Map<string, Draft>) => Map<string, Draft>)): void {
  const updated = setDraftsRaw(next)
  syncMcpDraftExitGuard(updated)
}

onAuthChange(() => setDrafts(new Map()))

export function updateMcpFormField<K extends keyof McpForm>(
  form: Readonly<McpForm>,
  field: K,
  value: McpForm[K],
): McpForm {
  if (field === "type") {
    const nextType = value as McpForm["type"]
    if (nextType === form.type) return { ...form }
    const retainedProperties: Partial<Record<"remote" | "local", readonly McpProperty[]>> = {
      ...form.retainedProperties,
      [form.type]: form.properties,
    }
    return {
      ...form,
      type: nextType,
      properties: retainedProperties[nextType] ?? [],
      retainedProperties,
    }
  }
  return { ...form, [field]: value }
}

export function createMcpAddDraft(scope: Pick<ResourceScope, "selectedDirectory" | "mcpPanelActive" | "setShowAddMcp" | "loading" | "refs">) {
  const { selectedDirectory, mcpPanelActive, setShowAddMcp, loading, refs } = scope
  let disposed = false
  onCleanup(() => { disposed = true })
  const key = () => JSON.stringify([selectedDirectory(), captureApiAuthority().revision])
  const currentDraft = () => drafts().get(key())
  const mcpForm = () => currentDraft()?.form ?? emptyForm
  function update(form: Readonly<McpForm>, open = true) {
    const id = key()
    setDrafts(previous => new Map(previous).set(id, { key: id, form, open }))
  }
  function setMcpForm<K extends keyof McpForm>(field: K, value: McpForm[K]) {
    update(updateMcpFormField(mcpForm(), field, value))
  }

  function openMcpEdit(form: McpForm) {
    setMcpDraftError(undefined)
    update(form)
    queueMicrotask(() => {
      if (!disposed && mcpPanelActive() && currentDraft()?.form === form) refs.mcpAddNameInput?.focus()
    })
  }

  const [mcpDraftError, setMcpDraftError] = createSignal<
    | { field: "duplicate-name"; name: string }
    | { field: "remote-url" }
    | { field: "args"; quote: McpArgumentQuoteError["quote"] }
  >()
  createComputed(on(key, () => setMcpDraftError(undefined)))
  createComputed(() => {
    const open = !!currentDraft()?.open
    setShowAddMcp(open)
    if (!open) setMcpDraftError(undefined)
  })

  function discard(draft: Draft): boolean {
    // Collapsing the disclosure preserves the form token. Editing replaces it.
    if (drafts().get(draft.key)?.form !== draft.form) return false
    setDrafts(previous => {
      const next = new Map(previous)
      next.delete(draft.key)
      return next
    })
    return true
  }

  const mcpDuplicateNameError = () => {
    const error = mcpDraftError()
    return error?.field === "duplicate-name" ? error : undefined
  }
  const mcpArgsError = () => {
    const error = mcpDraftError()
    return error?.field === "args" ? error : undefined
  }
  const mcpDraftValid = () => {
    const form = mcpForm()
    if (!form.name.trim() || !mcpPropertiesValid(form)) return false
    if (form.type === "local") return Boolean(form.command.trim())
    if (!form.url.trim()) return false
    if (form.credentialType === "none") return true
    return (
      (Boolean(form.credentialSecret.trim()) || canKeepMcpCredential(form) && !form.credentialSecret) &&
      (form.credentialType === "bearer" || Boolean(form.credentialName.trim()))
    )
  }

  function focusCloseOrigin(draft: Draft) {
    const editedName = draft.form.editingOriginalName?.trim()
    if (editedName) {
      const rowEdit = refs.mcpList?.querySelector<HTMLButtonElement>(
        `[data-ui="mcp-connection-entry"][data-mcp-name="${CSS.escape(editedName)}"] [data-ui="mcp-connection-edit"]:enabled`,
      )
      if (rowEdit?.isConnected) {
        rowEdit.focus({ preventScroll: true })
        requestAnimationFrame(() => {
          if (rowEdit.isConnected && document.activeElement === rowEdit) {
            rowEdit.scrollIntoView({ block: "nearest", inline: "nearest" })
          }
        })
        return
      }
    }
    if (refs.mcpAddTrigger?.isConnected) {
      const trigger = refs.mcpAddTrigger
      trigger.focus({ preventScroll: true })
      requestAnimationFrame(() => {
        if (trigger.isConnected && document.activeElement === trigger) {
          trigger.scrollIntoView({ block: "nearest", inline: "nearest" })
        }
      })
    }
  }

  function collapseMcpAddForm() {
    const draft = currentDraft()
    if (!draft || !draft.open || loading()) return
    focusCloseOrigin(draft)
    if (!isMcpFormDirty(draft.form)) {
      discard(draft)
      return
    }
    update(draft.form, false)
  }

  function dismissMcpAddForm() {
    const draft = currentDraft()
    if (!draft || loading()) return
    focusCloseOrigin(draft)
    discard(draft)
  }

  function toggleMcpAddForm() {
    if (loading()) return
    const draft = currentDraft()
    if (draft?.open) {
      if (!isMcpFormDirty(draft.form)) {
        discard(draft)
      } else {
        update(draft.form, false)
      }
      return
    }

    const directory = selectedDirectory()
    const authority = captureApiAuthority()
    const previousFocus = document.activeElement
    update(draft?.form ?? emptyForm)
    queueMicrotask(() => {
      if (disposed || !mcpPanelActive() || !currentDraft()?.open || selectedDirectory() !== directory || !isApiAuthorityCurrent(authority))
        return
      if (document.activeElement === previousFocus && refs.mcpAddNameInput?.isConnected) refs.mcpAddNameInput.focus()
    })
  }

  return {
    currentDraft, discard, openMcpEdit, mcpForm, setMcpForm, mcpDraftError, setMcpDraftError,
    mcpDuplicateNameError, mcpArgsError, mcpDraftValid, collapseMcpAddForm, dismissMcpAddForm, toggleMcpAddForm,
    isDraftDirty: (form: ReturnType<typeof mcpForm>) => isMcpFormDirty(form),
  }
}
