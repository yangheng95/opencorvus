import type { ComposerPrediction } from "@opencorvus-ai/sdk"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { publishedCardTreeVersion } from "../store/card-tree"
import { sessionInboxHasPending } from "../store/session-inbox"
import { apiRequest, captureApiAuthority } from "./api"
import { composerDraftsReady, composerDraftStore } from "./composer-draft"
import { directoryScopedPath } from "./task-path"
import { composerReplySource } from "./tree-writer"

export function createComposerPrediction(input: {
  target: () => { sessionID: string; directory: string } | undefined
  draftKey: () => string
  available: () => boolean
  busy: () => boolean
}) {
  const [visible, setVisible] = createSignal(document.visibilityState === "visible")
  const visibility = () => setVisible(document.visibilityState === "visible")
  document.addEventListener("visibilitychange", visibility)
  onCleanup(() => document.removeEventListener("visibilitychange", visibility))
  const [preview, setPreview] = createSignal<ComposerPrediction>()
  const consumed = new Set<string>()
  let runningSession: string | undefined

  const source = createMemo(() => {
    const target = input.target()
    if (!target || !appStore.connected || !appStore.config?.composer_predictions?.enabled) return
    const { sessionID, directory } = target
    if (input.busy()) {
      runningSession = sessionID
      return
    }
    if (!visible() || !input.available() || !composerDraftsReady() || !appStore.composerModel ||
        !input.draftKey() || composerDraftStore.drafts[input.draftKey()] || sessionInboxHasPending(sessionID)) return
    publishedCardTreeVersion()
    const reply = composerReplySource(sessionID)
    if (!reply) return
    const authority = captureApiAuthority()
    const id = JSON.stringify([authority.revision, directory, sessionID, reply.inputMessageID, reply.assistantMessageID])
    const key = JSON.stringify([id, boardStore.selectEpoch, input.draftKey(), appStore.composerModel])
    return { ...reply, id, key, directory, sessionID, authority }
  }, undefined, { equals: (a, b) => a?.key === b?.key })

  function dismiss() {
    const item = source()
    if (item) {
      if (consumed.size >= 100) consumed.delete(consumed.values().next().value!)
      consumed.add(item.id)
    }
    setPreview(undefined)
  }

  createEffect(() => {
    const target = source()
    setPreview(undefined)
    if (!target || consumed.has(target.id)) return
    const { directory, sessionID, inputMessageID, assistantMessageID, authority } = target
    const trigger = runningSession === sessionID ? "live" : "catch_up"
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      if (controller.signal.aborted || consumed.has(target.id)) return
      runningSession = undefined
      try {
        const path = directoryScopedPath(`session/${encodeURIComponent(sessionID)}/composer-prediction`, directory, "predict next message")
        const response = await apiRequest<ComposerPrediction>(path, {
          method: "POST", authority, signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ inputMessageID, assistantMessageID, trigger }),
        })
        if (!response.ok || controller.signal.aborted || target !== source() || consumed.has(target.id)) return
        const result = response.body
        if (result?.assistantMessageID === assistantMessageID && result.inputMessageID === inputMessageID &&
            typeof result.suggestion === "string" && result.suggestion) setPreview(result)
      } catch {
        // An optional prediction has no authority over the conversation or its input.
      }
    }, trigger === "live" ? 180 : 350)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  })

  return {
    text: () => source() ? preview()?.suggestion : undefined,
    current: () => source(),
    dismiss,
  }
}
