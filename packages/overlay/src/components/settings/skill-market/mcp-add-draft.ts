import { createComputed, createSignal, on, onCleanup } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../../../services/api"
import type { McpArgumentQuoteError, RemoteMcpCredentialType, RemoteMcpTransport } from "../../../services/mcp"
import type { ResourceScope } from "./scope"

interface McpForm {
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

// The form is the in-memory draft. Tab departure retains it, while a
// matching receipt can retire it even after the original panel unmounts.
type Draft = { key: string; form: Readonly<McpForm>; open: boolean }
const [drafts, setDrafts] = createSignal(new Map<string, Draft>())
onAuthChange(() => setDrafts(new Map()))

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
    update({ ...mcpForm(), [field]: value })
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
    if (!form.name.trim()) return false
    if (form.type === "local") return Boolean(form.command.trim())
    if (!form.url.trim()) return false
    if (form.credentialType === "none") return true
    return (
      Boolean(form.credentialSecret.trim()) &&
      (form.credentialType === "bearer" || Boolean(form.credentialName.trim()))
    )
  }

  function collapseMcpAddForm() {
    const draft = currentDraft()
    if (!draft || !draft.open || loading()) return
    if (refs.mcpAddTrigger?.isConnected) refs.mcpAddTrigger.focus()
    update(draft.form, false)
  }

  function dismissMcpAddForm() {
    const draft = currentDraft()
    if (!draft || loading()) return
    if (refs.mcpAddTrigger?.isConnected) refs.mcpAddTrigger.focus()
    discard(draft)
  }

  function toggleMcpAddForm() {
    if (loading()) return
    const draft = currentDraft()
    if (draft?.open) {
      update(draft.form, false)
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
    currentDraft, discard, mcpForm, setMcpForm, mcpDraftError, setMcpDraftError,
    mcpDuplicateNameError, mcpArgsError, mcpDraftValid, collapseMcpAddForm, dismissMcpAddForm, toggleMcpAddForm,
  }
}
