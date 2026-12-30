import { createRevision } from "../../../utils/operation-revision"
import { batch, createEffect, untrack } from "solid-js"
import { ApiError, captureApiAuthority } from "../../../services/api"
import {
  editRsiAsset, fetchRsiAssetContent, fetchRsiGenerationDiff, type RsiAssetContentResponse,
} from "../../../services/rsi-genome"
import { formatErrorDetails } from "../../../services/diagnostics"
import { operationDetail, outcomeTitle, pending } from "../rsi-control"
import { formatErrorSummary } from "../../../utils/error-details"
import { t } from "../../../utils/i18n"
import type { AssetSubmission } from "./model"
import type { createGenomeState } from "./state"

export function createAssetEditorController(genome: ReturnType<typeof createGenomeState>, resourceKey: () => unknown) {
  const {
    refs, overviewState, readyData, activePointer, effectiveScope, refresh, setActionBanner, watchOperation,
    setSettingsOpen, setConflict, saving, setSaving, setEarlierSaved, assetFeedback, setAssetFeedback, setDiffState,
    assetState, setAssetState, assetDraftContent, setAssetDraftContent, setAssetCommitTitle, assetCommitTitle,
    drafts, draftKey, rememberDraft, view, current,
  } = genome

  let diffReturnFocus: HTMLElement | null = null
  let assetReturnFocus: HTMLElement | null = null
  let assetReturnPath: string | null = null
  let assetSubmitHadFocus = false

  function focusAssetFeedbackOrEditor() {
    const request = genome.editorView
    const feedback = assetFeedback()
    const shouldFocus = assetSubmitHadFocus
    assetSubmitHadFocus = false
    window.requestAnimationFrame(() => {
      if (!request || genome.editorView !== request || !current(request, genome.assetRequestSeq) ||
          assetFeedback() !== feedback || genome.disposed || !refs.panelRoot?.isConnected) return
      const editor = refs.panelRoot.querySelector<HTMLElement>('[data-ui="rsi-asset-editor"]')
      if (!editor?.isConnected || editor.closest("[hidden], [inert]")) return
      const feedbackEl = editor.querySelector<HTMLElement>('[data-ui="rsi-asset-feedback"]')
      feedbackEl?.scrollIntoView({ block: "nearest" })
      if (!shouldFocus) return
      const active = document.activeElement
      const lostFocus =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        !active.isConnected ||
        active.matches(":disabled")
      if (!lostFocus) return
      const target =
        (feedbackEl?.isConnected ? feedbackEl : null) ??
        editor.querySelector<HTMLTextAreaElement>("textarea.rsi-genome-textarea:not(:disabled)") ??
        editor
      target.focus({ preventScroll: true })
    })
  }

  function restoreTriggerFocus(target: HTMLElement | null, fallbackSelector?: () => HTMLElement | null) {
    queueMicrotask(() => {
      if (genome.disposed) return
      const element = target?.isConnected ? target : fallbackSelector?.()
      if (!element?.isConnected) return
      element.scrollIntoView({ block: "nearest" })
      element.focus({ preventScroll: true })
    })
  }

  function inspectGenerationDiff(commitSha: string, baseCommitSha?: string, trigger?: HTMLElement | null) {
    const activeScope = effectiveScope()
    const authority = captureApiAuthority()
    diffReturnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    genome.diffRead?.abort()
    const controller = (genome.diffRead = new AbortController())
    const request = view(++genome.diffRequestSeq)
    batch(() => {
      setSettingsOpen(false)
      setDiffState({ status: "loading", commitSha })
    })
    queueMicrotask(() => {
      if (!genome.disposed && !controller.signal.aborted && refs.panelRoot?.isConnected && current(request, genome.diffRequestSeq)) {
        const viewer = refs.panelRoot.querySelector<HTMLElement>('[data-ui="rsi-diff-viewer"]')
        if (!viewer) return
        viewer.scrollIntoView({ block: "start" })
        viewer.focus({ preventScroll: true })
      }
    })
    void fetchRsiGenerationDiff({
      scope: activeScope,
      commitSha,
      baseCommitSha,
      signal: controller.signal,
      projectID: request.projectID,
      authority,
    })
      .then((diff) => {
        if (controller.signal.aborted || request.requestSequence !== genome.diffRequestSeq) return
        if (!current(request, genome.diffRequestSeq)) return setDiffState({ status: "idle" })
        setDiffState({ status: "ready", diff })
      })
      .catch((error) => {
        if (controller.signal.aborted || request.requestSequence !== genome.diffRequestSeq) return
        if (!current(request, genome.diffRequestSeq)) return setDiffState({ status: "idle" })
        setDiffState({ status: "error", commitSha, error })
      })
  }

  createEffect(() => {
    const key = resourceKey()
    untrack(() => {
      const state = assetState()
      if (state.status === "idle") return
      if (!key) {
        genome.assetRead?.abort()
        ++genome.assetRequestSeq
        if (overviewState().status !== "failed") closeEditor({ restoreFocus: false })
        return
      }
      if (state.status === "ready" && saving()) return
      openAssetEditor(state.status === "ready" ? state.asset.path : state.path)
    })
  })

  function openAssetEditor(path: string, options?: { focus?: boolean; trigger?: HTMLElement | null }) {
    if (!activePointer()) return
    if (options?.focus) {
      assetReturnPath = path
      assetReturnFocus =
        options.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    }
    genome.assetRead?.abort()
    const controller = (genome.assetRead = new AbortController())
    const activeScope = effectiveScope()
    const authority = captureApiAuthority()
    const request = view(++genome.assetRequestSeq)
    const origin = options?.focus ? assetReturnFocus : null
    const eligible = () => !document.activeElement || document.activeElement === document.body ||
      document.activeElement === document.documentElement || document.activeElement === origin
    const requestedFocus = options?.focus && eligible()
    const focusEditor = () => {
      if (!requestedFocus || !eligible()) return
      queueMicrotask(() => {
        if (controller.signal.aborted || !current(request, genome.assetRequestSeq) ||
            !refs.panelRoot?.isConnected || !eligible()) return
        const editor = refs.panelRoot.querySelector<HTMLElement>('[data-ui="rsi-asset-editor"]')
        if (!editor?.isConnected || editor.closest("[hidden], [inert]")) return
        editor.scrollIntoView({ block: "start" })
        editor.focus({ preventScroll: true })
      })
    }
    setConflict()
    setSaving()
    setAssetFeedback(null)
    setAssetState({ status: "loading", path })
    void fetchRsiAssetContent({
      scope: activeScope,
      path,
      projectID: request.projectID,
      authority,
      signal: controller.signal,
    })
      .then((asset) => {
        if (controller.signal.aborted || !current(request, genome.assetRequestSeq)) return
        batch(() => {
          genome.editorView = request
          const draft = drafts.get(draftKey(request, asset.path))
          const original = draft?.asset ?? asset
          setAssetState({ status: "ready", asset: original })
          setAssetDraftContent(draft?.content ?? asset.content)
          setAssetCommitTitle(draft?.title)
          genome.edits = draft?.edits ?? createRevision()
          setEarlierSaved(false)
          setSaving(draft?.submission)
          if (
            original.deployment.activationID !== asset.deployment.activationID ||
            original.deployment.revision !== asset.deployment.revision
          )
            setConflict(asset)
        })
        focusEditor()
      })
      .catch((error) => {
        if (controller.signal.aborted || !current(request, genome.assetRequestSeq)) return
        setAssetState({ status: "error", path, error })
        focusEditor()
      })
  }

  function closeDiff() {
    genome.diffRead?.abort()
    ++genome.diffRequestSeq
    setDiffState({ status: "idle" })
    const target = diffReturnFocus
    diffReturnFocus = null
    restoreTriggerFocus(target)
  }

  function editDraft(asset: RsiAssetContentResponse, field: "title" | "content", value: string) {
    genome.edits.advance()
    setAssetFeedback(null)
    if (field === "title") setAssetCommitTitle(value)
    else setAssetDraftContent(value)
    rememberDraft(asset)
  }

  function acceptLatest(latest: RsiAssetContentResponse) {
    genome.assetRead?.abort()
    genome.edits.advance()
    setAssetFeedback(null)
    genome.editorView = {
      ...view(++genome.assetRequestSeq),
      activationID: latest.deployment.activationID,
      revision: latest.deployment.revision,
    }
    setAssetState({ status: "ready", asset: latest })
    setConflict()
    rememberDraft(latest)
  }

  function closeEditor(options?: { restoreFocus?: boolean }) {
    genome.assetRead?.abort()
    genome.assetRequestSeq++
    genome.editorView = undefined
    assetSubmitHadFocus = false
    setSaving()
    setConflict()
    setAssetFeedback(null)
    setAssetState({ status: "idle" })
    const target = assetReturnFocus
    const targetPath = assetReturnPath
    assetReturnFocus = null
    assetReturnPath = null
    if (options?.restoreFocus !== false) {
      restoreTriggerFocus(target, () => {
        if (!refs.panelRoot?.isConnected) return null
        if (targetPath) {
          const buttons = refs.panelRoot.querySelectorAll<HTMLElement>('[data-ui="rsi-asset-edit-btn"]')
          for (const button of buttons) {
            if (button.dataset.assetPath === targetPath) return button
          }
        }
        return refs.panelRoot.querySelector<HTMLElement>(
          'input[type="search"]:not(:disabled), input:not(:disabled):not([type="hidden"])',
        )
      })
    }
  }

  async function reviewLatest(asset: RsiAssetContentResponse) {
    if (!activePointer()) return
    genome.assetRead?.abort()
    const controller = (genome.assetRead = new AbortController())
    const request = view(++genome.assetRequestSeq)
    const owns = () => !controller.signal.aborted && current(request, genome.assetRequestSeq)
    try {
      const latest = await fetchRsiAssetContent({
        scope: asset.scope, projectID: asset.projectID, path: asset.path,
        authority: { revision: request.authorityRevision }, signal: controller.signal,
      })
      if (!owns()) return
      setConflict(latest)
      setSaving()
      refresh()
    } catch (cause) {
      if (owns()) setActionBanner({ tone: "error", titleKey: "rsi.action_failed", detail: formatErrorSummary(cause) })
    }
  }

  async function saveAsset(asset: RsiAssetContentResponse, restore: boolean) {
    const request = genome.editorView
    if (
      !request ||
      request.scopeKey !== activePointer()?.scopeKey ||
      request.authorityRevision !== captureApiAuthority().revision ||
      request.gatewayInstanceID !== readyData()?.gatewayInstanceID
    )
      throw new Error(t("rsi.draft.invalid"))
    if (
      !current(request, genome.assetRequestSeq) ||
      request.activationID !== asset.deployment.activationID ||
      request.revision !== asset.deployment.revision
    )
      return reviewLatest(asset)
    if (saving()) return
    const key = draftKey(request, asset.path)
    const submission: AssetSubmission = genome.edits.snapshot({
      title: restore ? t("rsi.assets.default_restore_title", { path: asset.path }) : assetCommitTitle().trim(),
      content: restore ? null : assetDraftContent(),
    })
    assetSubmitHadFocus = Boolean(
      refs.panelRoot?.querySelector<HTMLElement>('[data-ui="rsi-asset-editor"]')?.contains(document.activeElement),
    )
    setEarlierSaved(false)
    setAssetFeedback(null)
    setSaving(submission)
    rememberDraft(asset, submission)
    const settleDispatch = (receipt?: AssetSubmission) => {
      const draft = drafts.get(key)
      if (draft?.submission === submission) draft.submission = receipt
      if (saving() === submission) setSaving(receipt)
    }
    try {
      let extraEdits: Array<{ path: string; content: string | null }> | undefined
      if (restore) {
        if (asset.kind === "micro_tool") {
          const companion = asset.path.endsWith(".json")
            ? asset.path.replace(/\.json$/, ".ts")
            : asset.path.endsWith(".ts")
              ? asset.path.replace(/\.ts$/, ".json")
              : null
          if (companion) extraEdits = [{ path: companion, content: null }]
        } else if (asset.kind === "expert_squad") {
          const parts = asset.path.split("/")
          if (parts[0] === "expert-squads" && parts[1] && parts[2] === "expert-squad.jsonc") {
            const prefix = `expert-squads/${parts[1]}/`
            const siblings = (readyData()?.assets ?? [])
              .filter((entry) => entry.overriddenInScope && entry.path.startsWith(prefix) && entry.path !== asset.path)
              .map((entry) => ({ path: entry.path, content: null as string | null }))
            if (siblings.length > 0) extraEdits = siblings
          }
        }
      }
      const op = await editRsiAsset({
        scope: asset.scope,
        projectID: request.projectID,
        expected: asset.deployment,
        authority: { revision: request.authorityRevision },
        path: asset.path,
        content: submission.content,
        ...(extraEdits ? { extraEdits } : {}),
        title: submission.title,
      })
      settleDispatch({ ...submission, operationID: op.operationID })
      return op
    } catch (error) {
      const editor = assetState()
      const ownsEditor = genome.editorView === request && current(request, genome.assetRequestSeq) &&
        editor.status === "ready" && editor.asset.path === asset.path && saving() === submission &&
        drafts.get(key)?.submission === submission
      settleDispatch()
      if (!ownsEditor) return
      if (error instanceof ApiError && error.status === 409)
        return reviewLatest(asset)
      setAssetFeedback({
        tone: "error",
        title: t("rsi.action_failed"),
        detail: formatErrorDetails(error),
      })
      focusAssetFeedbackOrEditor()
      throw error
    }
  }

  watchOperation(() => saving()?.operationID, op => {
    const state = assetState()
    const submission = saving()
    if (state.status !== "ready" || !submission || submission.operationID !== op.operationID) return
    if (op.state === "conflict") {
      assetSubmitHadFocus = false
      setSaving()
      rememberDraft(state.asset)
      void reviewLatest(state.asset)
    } else if (["activated", "staged", "promoted"].includes(op.state)) {
      assetSubmitHadFocus = false
      if (genome.edits.current(submission.revision)) {
        if (genome.editorView) drafts.delete(draftKey(genome.editorView, state.asset.path))
        closeEditor()
      } else {
        setSaving()
        setEarlierSaved(true)
        rememberDraft(state.asset)
      }
    } else if (!pending(op)) {
      setSaving()
      rememberDraft(state.asset)
      setAssetFeedback({
        tone: "error",
        title: outcomeTitle(op.state),
        message: operationDetail(op) || undefined,
        detail: op.reasonCode,
        operationID: op.operationID,
        reasonCode: op.reasonCode,
        costMicro: op.costMicro,
      })
      focusAssetFeedbackOrEditor()
    }
  })

  return { inspectGenerationDiff, openAssetEditor, closeEditor, editDraft, acceptLatest, saveAsset, closeDiff }
}
