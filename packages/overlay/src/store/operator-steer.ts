import { createSignal, untrack } from "solid-js"
import { captureApiAuthority, onAuthChange } from "../services/api-state"
import { activeTaskID, selectedTaskDirectory } from "./board"

const RETAINED_TARGETS = 64

type Request = { requestID: string; message: string }

function createDraft(key: string) {
  const [text, setText] = createSignal("")
  const [open, setOpen] = createSignal(false)
  const [error, setError] = createSignal("")
  const [sending, setSending] = createSignal(false)
  return { key, text, setText, open, setOpen, error, setError, sending, setSending, consumers: 0 }
}

type Draft = ReturnType<typeof createDraft>
const drafts = new Map<string, Draft>()
const retries = new Map<string, Request>()
const [receipts, setReceipts] = createSignal(new Map<string, string>())

export function retireOperatorSteers() {
  drafts.clear()
  retries.clear()
  setReceipts(new Map())
}
onAuthChange(retireOperatorSteers)

function prune() {
  // Active editors and in-flight requests own their state. Failed drafts
  // compete only with other inactive drafts, independently of receipts.
  const inactive = [...drafts.values()].filter((draft) => !draft.consumers && !draft.sending())
  for (const draft of inactive.slice(0, Math.max(0, inactive.length - RETAINED_TARGETS))) {
    drafts.delete(draft.key)
    retries.delete(draft.key)
  }
}

export function acquireOperatorSteer(sessionID: string) {
  const key = JSON.stringify([captureApiAuthority().revision, selectedTaskDirectory(), activeTaskID(), sessionID])
  const state = drafts.get(key) ?? createDraft(key)
  drafts.delete(key)
  drafts.set(key, state)
  state.consumers++
  const owns = () => drafts.get(key) === state
  return {
    ...state,
    release() {
      state.consumers--
      untrack(prune)
    },
    receipt: () => receipts().get(key) ?? "",
    request: () => retries.get(key),
    begin(request: Request) {
      retries.set(key, request)
      state.setSending(true)
      state.setError("")
      setReceipts((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
    },
    accept(request: Request, receiptID: string) {
      if (!owns() || retries.get(key) !== request) return
      retries.delete(key)
      if (state.text().trim() === request.message) state.setText("")
      setReceipts((current) => {
        const next = new Map(current)
        next.set(key, receiptID)
        while (next.size > RETAINED_TARGETS) next.delete(next.keys().next().value!)
        return next
      })
    },
    finish() {
      state.setSending(false)
      untrack(prune)
    },
  }
}
