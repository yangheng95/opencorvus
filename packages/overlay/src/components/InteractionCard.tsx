// ── InteractionCard ──
// Single self-contained component used wherever the UI surfaces a pending
// `permission` or `question` interaction:
//   • inline in the conversation timeline (CardParts)
// Shares question drafts for the lifetime of the same pending request.
// Owns its own busy / error state and dispatches replies through
// the shared `interaction-reply` service (which carries a scoped interaction mutex), so
// callers don't need to wire callbacks. Permissions retain their structured
// Request scope through the shared approval/history content component.
//
// Visual treatment lives in `styles/surfaces/card.04-interactions.css` under `.interaction-card`,
// reusing the same `--card-*` design vars as the agent / goal cards so all
// system-prompt cards share one look.

import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import { composeQuestionAnswer } from "@opencorvus-ai/transport-protocol"
import { distinctOptionDescription } from "../utils/question-option"
import { questionDraft } from "../store/question-draft"
import { interactionReplyKey, permissionDraft } from "../store/permission-draft"
import { captureTranscriptActionFollow } from "../utils/dom-utils"
import { formatErrorSummary } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import { formatDuration } from "../utils/time"
import { isFormSubmitShortcut } from "../utils/keyboard"
import { permissionAllowProjectLabel } from "../utils/permission-grant-scope"
import { PermissionRequestContent } from "./PermissionRequestContent"
import { boardStore, loadBoard } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import {
  type InteractionReplyEndpoint,
  type InteractionQuestion,
  type InteractionData,
  type InteractionReplyTarget,
  type PermissionDecision,
  canResumeInteractionSelection,
  InteractionSubmissionConflict,
  interactionSubmissionPending,
  replyInteraction,
  rejectInteraction,
} from "../services/interaction-reply"
import { currentTraceDirectory } from "../services/trace-directory"
import { permissionReviewItems, type PermissionReviewItem } from "../services/interaction-contract"
import { reportError } from "../services/diagnostics"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { TextField } from "./ui/TextField"
import { Checkbox } from "./ui/Checkbox"
import { Radio, RadioGroup } from "./ui/RadioGroup"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export type { InteractionData } from "../services/interaction-reply"

export interface InteractionCardProps {
  interaction: InteractionData
  pending?: readonly InteractionData[]
  surface?: "inline" | "dialog"
  captureSideChatReply?: () => {
    owns: () => boolean
    follow: () => void
    composer: () => HTMLTextAreaElement | undefined
  }
}

export function InteractionCard(props: InteractionCardProps) {
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")
  const instanceID = createUniqueId()
  let cardElement: HTMLDivElement | undefined
  let errorElement: HTMLDivElement | undefined
  let mounted = true
  let actionGeneration = 0
  onCleanup(() => {
    mounted = false
    actionGeneration++
  })

  const isPermission = () => props.interaction.type === "permission"
  const isDialogSurface = () => props.surface === "dialog"
  const dataKind = () => (isPermission() ? "interaction-permission" : "interaction-question")
  const iconName = () => (isPermission() ? "interaction-permission" : "interaction-question")
  const iconLabel = () => (isPermission() ? t("interaction.icon.permission") : t("interaction.icon.question"))
  const title = () => props.interaction.title
  const reconciliation = () => Boolean(props.interaction.payload?.activity_reconciliation)
  const domIDPrefix = createMemo(() => `interaction-${domID(instanceID)}-${domID(props.interaction.id)}`)

  const questions = createMemo<InteractionQuestion[]>(() => {
    const q = props.interaction?.payload?.questions
    return Array.isArray(q) ? q : []
  })
  const permissionChoices = createMemo<PermissionDecision[]>(() => {
    const choices = props.interaction.payload?.choices ?? []
    return choices.filter(
      (choice): choice is PermissionDecision =>
        choice === "allow_once" || choice === "allow_task" || choice === "allow_project",
    )
  })
  const allowProjectLabel = createMemo(() => permissionAllowProjectLabel(props.interaction?.payload?.scope))
  const replyEndpoint = createMemo<InteractionReplyEndpoint>(() =>
    props.interaction.replyEndpoint ?? "interaction",
  )
  const replyTarget = () => ({
    id: props.interaction.id,
    directory: String(props.interaction.directory || "").trim() || currentTraceDirectory(),
  })

  const requestKey = createMemo(() => interactionReplyKey(replyTarget(), replyEndpoint()))
  const busy = () => submitting() || interactionSubmissionPending(requestKey())
  const [review, setReview] = createSignal<readonly PermissionReviewItem[]>()
  const reviewable = createMemo(() => {
    if (!isPermission() || !props.pending) return []
    const endpoint = replyEndpoint()
    const { directory } = replyTarget()
    return permissionReviewItems(props.interaction, props.pending.filter(item => {
      if (item.type !== "permission" || item.status !== "pending") return false
      const target = { id: item.id, directory }
      return !interactionSubmissionPending(interactionReplyKey(target, endpoint)) &&
        !permissionDraft(target, endpoint, item).read().trim()
    }))
  })
  const reviewCurrent = createMemo(() => {
    const items = review()
    if (!items) return false
    const pending = new Map(reviewable().map(item => [item.id, item.callID]))
    return items.every(item => pending.get(item.id) === item.callID)
  })
  createEffect(() => {
    requestKey()
    actionGeneration++
    setSubmitting(false)
    setError("")
    setReview(undefined)
  })
  const note = createMemo(() => isPermission() ? permissionDraft(replyTarget(), replyEndpoint(), props.interaction) : undefined)
  const draftOwner = createMemo(() => isPermission() ? undefined : questionDraft(props.interaction, replyTarget().directory))
  const deadline = () => draftOwner()?.deadline
  const automaticLabel = createMemo(() => {
    const value = deadline()
    if (value?.kind !== "automatic") return
    return questions()[0]?.options?.find((option) => option.value === value.answer)?.label
  })
  const [remainingSeconds, setRemainingSeconds] = createSignal<number>()
  const expired = () => remainingSeconds() === 0
  createEffect(() => {
    const value = deadline()
    if (!value) {
      setRemainingSeconds(undefined)
      return
    }
    let timer: number
    const tick = () => {
      const ms = value.timeExpires - Date.now()
      const seconds = Math.max(0, Math.ceil(ms / 1_000))
      setRemainingSeconds(seconds)
      if (seconds > 0) timer = window.setTimeout(tick, ms - (seconds - 1) * 1_000)
    }
    tick()
    onCleanup(() => window.clearTimeout(timer))
  })
  const customText = () => reconciliation() ? [] : draftOwner()?.read().customText ?? []

  function getSelected(qIdx: number): string[] {
    return draftOwner()?.read().selected[qIdx] ?? []
  }

  const filledQuestionCount = createMemo(() => questions().filter((_, index) =>
    getSelected(index).length > 0 || !!(customText()[index] ?? "").trim(),
  ).length)
  const incompleteQuestions = () => questions().length > 0 && filledQuestionCount() < questions().length

  function toggleOption(qIdx: number, value: string, multiple: boolean) {
    draftOwner()?.write((prev) => {
      const next = [...prev.selected]
      const current = next[qIdx] ?? []
      next[qIdx] = multiple
        ? current.includes(value)
          ? current.filter((candidate) => candidate !== value)
          : [...current, value]
        : [value]
      return { ...prev, selected: next }
    })
  }

  function setCustomAt(qIdx: number, value: string) {
    draftOwner()?.write((prev) => {
      const next = [...prev.customText]
      next[qIdx] = value
      return { ...prev, customText: next }
    })
  }

  function clearAnswer(qIdx: number) {
    draftOwner()?.write((prev) => {
      const selected = [...prev.selected]
      const customText = [...prev.customText]
      selected[qIdx] = []
      customText[qIdx] = ""
      return { ...prev, selected, customText }
    })
  }

  async function runAction(fn: (target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) => Promise<void>) {
    // A background tab can delay the display tick past the absolute deadline.
    if (busy() || (!isPermission() && !draftOwner()?.pending())) return
    const generation = ++actionGeneration
    const interactionID = props.interaction.id
    const authority = captureApiAuthority()
    const owns = () =>
      mounted &&
      generation === actionGeneration &&
      props.interaction.id === interactionID &&
      isApiAuthorityCurrent(authority)
    const target = replyTarget()
    const endpoint = replyEndpoint()
    const source = boardStore.selectedSource ? { ...boardStore.selectedSource } : null
    const selectionEpoch = boardStore.selectEpoch
    const draft = draftOwner()
    // A stream update can detach this card before the HTTP response arrives.
    const sideChat = props.captureSideChatReply?.()
    const shouldRestoreComposer = !isDialogSurface()
    // The submitting row changes the scroll height synchronously in Side Chat.
    // Capture the operator's position before adding it or removing a prior error.
    let followReply: (() => void) | undefined
    if (cardElement?.isConnected) {
      cardElement.focus({ preventScroll: true })
      if (!isDialogSurface()) followReply = captureTranscriptActionFollow(cardElement)
    }
    setSubmitting(true)
    setError("")
    try {
      await fn(target, endpoint)
      draft?.clear()
      const stillSameSelection = canResumeInteractionSelection({
        authorityCurrent: isApiAuthorityCurrent(authority),
        selectionEpoch,
        currentSelectionEpoch: boardStore.selectEpoch,
        source,
        currentSource: boardStore.selectedSource,
      })
      if (!stillSameSelection || (sideChat && !sideChat.owns())) return
      followReply?.()
      if (sideChat) {
        sideChat.follow()
      } else if (source?.kind === "task" && currentTraceDirectory() === target.directory) {
        await loadBoard({ authority })
      }
      if (shouldRestoreComposer) {
        const submittedCard = cardElement
        requestAnimationFrame(() => {
          if (
            !isApiAuthorityCurrent(authority) ||
            (sideChat && !sideChat.owns()) ||
            selectionEpoch !== boardStore.selectEpoch ||
            boardStore.selectedSource?.kind !== source?.kind ||
            boardStore.selectedSource?.id !== source?.id
          ) {
            return
          }
          const active = document.activeElement
          if (
            active &&
            active !== document.body &&
            active.isConnected &&
            (!submittedCard || !submittedCard.contains(active))
          ) {
            return
          }
          const composer = sideChat
            ? sideChat.composer()
            : document.querySelector<HTMLTextAreaElement>("#solidChatComposer textarea")
          if (
            composer?.isConnected &&
            !composer.disabled &&
            composer.getClientRects().length > 0 &&
            !composer.closest('[inert], [hidden], [aria-hidden="true"]')
          ) {
            composer.focus({ preventScroll: true })
          }
        })
      }
    } catch (err: unknown) {
      if (!owns()) return
      setError(err instanceof InteractionSubmissionConflict ? t("interaction.submitting") : formatErrorSummary(err) || String(err))
      queueMicrotask(() => {
        if (!owns()) return
        const target = errorElement?.isConnected
          ? errorElement
          : cardElement?.isConnected
            ? cardElement
            : undefined
        target?.focus()
      })
    } finally {
      if (owns()) setSubmitting(false)
    }
  }

  // The keyed operation owns readiness through its cleanup. Reprojecting a
  // timeline part for the same request must retain its verified input.
  const [operationReady, setOperationReady] = createSignal(false)

  function changeReview(items?: readonly PermissionReviewItem[]) {
    if (busy()) return
    setOperationReady(false)
    setError("")
    setReview(items)
    cardElement?.focus({ preventScroll: true })
    cardElement?.querySelector(".interaction-card__content")?.scrollTo(0, 0)
  }
  function approveReview() {
    const items = review()
    if (!items || !reviewCurrent() || !operationReady()) return
    return runAction(async ({ directory }, endpoint) => {
      // Each reviewed request keeps its own decision slot, draft, and durable outcome.
      const results = await Promise.allSettled(items.map(({ id }) =>
        replyInteraction({ id, directory }, "allow_once", {}, endpoint)))
      const failed = results.filter(result => result.status === "rejected")
      if (failed.length) {
        // Live settlement of the first item can already have unmounted this card.
        reportError({
          id: "permission-review",
          title: t("permission.review_failed", { count: failed.length.toLocaleString(localeTag()) }),
          message: formatErrorSummary(failed[0]!.reason),
        })
      }
    })
  }

  const resolvePermission = (action: PermissionDecision) => {
    if (!operationReady()) return
    return runAction((target, endpoint) => replyInteraction(target, action, {}, endpoint))
  }
  const reject = () =>
    runAction((target, endpoint) =>
      rejectInteraction(target, endpoint, note()?.read()),
    )
  const submitAnswers = () => {
    if (incompleteQuestions()) return
    return runAction((target, endpoint) => {
      const answers = questions().map((question, idx) =>
        composeQuestionAnswer(question.options ?? [], getSelected(idx), customText()[idx] ?? ""),
      )
      return replyInteraction(target, "answer", { answers }, endpoint)
    })
  }

  return (
    <div
      class="interaction-card"
      data-kind={dataKind()}
      data-id={props.interaction.id}
      data-surface={isDialogSurface() ? "dialog" : "inline"}
      aria-busy={busy() ? "true" : "false"}
      tabIndex={-1}
      ref={cardElement}
    >
      <div
        class="interaction-card__content"
        data-ui={isDialogSurface() ? "interaction-dialog-scroll-region" : undefined}
      >
        <Show when={!isPermission() && title()}>
          <div class="interaction-card__title">
            <span class="interaction-card__icon" role="img" aria-label={iconLabel()}>
              <Icon name={iconName()} size="medium" />
            </span>
            {title()}
          </div>
        </Show>
        <Show when={isPermission() && requestKey()} keyed>
          <PermissionRequestContent
            interaction={props.interaction}
            review={review()}
            revealRegion={isDialogSurface() ? undefined : () => cardElement}
            onOperationReadyChange={setOperationReady}
          />
          <Show when={review() && !busy() && !reviewCurrent()}>
            <div class="interaction-card__error" role="alert">{t("permission.review_changed")}</div>
          </Show>
          <Show when={!review() && props.interaction.payload?.choices?.includes("deny")}>
            <div class="interaction-card__reject-note">
              <label
                class="interaction-card__reject-label"
                for={`${domIDPrefix()}-reject-reason`}
              >
                {t("interaction.reject_reason_label")}
              </label>
              <AutoGrowTextarea
                id={`${domIDPrefix()}-reject-reason`}
                class="interaction-card__reject-input"
                data-ui="permission-reject-reason"
                placeholder={t("interaction.reject_reason_placeholder")}
                rows={1}
                maxLines={4}
                readOnly={busy()}
                aria-busy={busy() || undefined}
                value={note()?.read() ?? ""}
                onKeyDown={(event) => {
                  if (!isFormSubmitShortcut(event, true)) return
                  event.preventDefault()
                  if (!busy()) void reject()
                }}
                onInput={(event) => note()?.write(event.currentTarget.value)}
              />
            </div>
          </Show>
        </Show>
        <Show when={error()}>
          <div
            class="interaction-card__error"
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            tabIndex={-1}
            ref={errorElement}
          >
            {t("interaction.error", { message: error() })}
          </div>
        </Show>
        <Show when={busy()}>
          <div class="interaction-card__status" role="status" aria-live="polite" aria-busy="true">
            {t("interaction.submitting")}
          </div>
        </Show>
        <Show when={!isPermission() && questions().length > 0}>
          <div class="interaction-card__questions">
            <For each={questions()}>
              {(q, qIdx) => {
                let questionElement: HTMLFieldSetElement | undefined
                const multi = q.multiple === true
                const allowCustom = () => !reconciliation() && q.custom !== false
                const opts = Array.isArray(q.options) ? q.options : []
                const questionID = () => `${domIDPrefix()}-question-${qIdx()}`
                const questionText = () => questionLabel(q)
                return (
                  <fieldset
                    class="interaction-card__question"
                    disabled={expired()}
                    aria-labelledby={questionID()}
                    aria-describedby={opts.length > 0 ? `${questionID()}-mode` : undefined}
                    ref={questionElement}
                  >
                    <legend class="interaction-card__question-heading">
                      <span id={questionID()} class="interaction-card__question-text">
                        <span class="interaction-card__question-position">
                          {t("interaction.question_position", {
                            index: (qIdx() + 1).toLocaleString(localeTag()),
                            count: questions().length.toLocaleString(localeTag()),
                          })}
                        </span>
                        {questionText()}
                      </span>
                      <Button
                        type="button"
                        class="interaction-card__clear"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        aria-describedby={questionID()}
                        aria-label={t("interaction.clear_answer_title")}
                        disabled={expired() || (getSelected(qIdx()).length === 0 && !customText()[qIdx()])}
                        aria-disabled={busy() || undefined}
                        onClick={() => {
                          if (busy()) return
                          clearAnswer(qIdx())
                          const input = questionElement?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
                            "input:enabled, textarea:enabled",
                          )
                          const target = input?.isConnected
                            ? input
                            : cardElement?.isConnected
                              ? cardElement
                              : undefined
                          target?.focus()
                        }}
                      >
                        {t("interaction.clear_answer")}
                      </Button>
                    </legend>
                    <Show when={opts.length > 0}>
                      <p id={`${questionID()}-mode`} class="interaction-card__question-hint">
                        {allowCustom()
                          ? t(multi ? "interaction.select_multiple" : "interaction.select_single")
                          : t(multi ? "interaction.require_multiple" : "interaction.require_single")}
                        <Show when={allowCustom()}>
                          {" "}{t("interaction.custom_answer_hint")}
                        </Show>
                      </p>
                      <Show
                        when={multi}
                        fallback={
                          <RadioGroup
                            class="interaction-card__options"
                            aria-labelledby={questionID()}
                            onFocusIn={(event) => {
                              const option = (event.target as Element | null)?.closest<HTMLElement>(".interaction-card__option")
                              option?.scrollIntoView({ block: "nearest", inline: "nearest" })
                            }}
                          >
                            <For each={opts}>
                              {(opt, optIdx) => {
                                const optionLabelID = () => `${questionID()}-option-${optIdx()}-label`
                                const optionDescID = () => `${questionID()}-option-${optIdx()}-desc`
                                const description = distinctOptionDescription(opt.label, opt.description)
                                return (
                                  <Radio
                                    class="interaction-card__option"
                                    name={`iq-${domIDPrefix()}-${qIdx()}`}
                                    value={opt.value}
                                    checked={getSelected(qIdx()).includes(opt.value)}
                                    disabled={busy() || opt.disabled === true}
                                    selected={getSelected(qIdx()).includes(opt.value)}
                                    aria-labelledby={optionLabelID()}
                                    aria-describedby={description ? optionDescID() : undefined}
                                    onChange={() => toggleOption(qIdx(), opt.value, false)}
                                  >
                                    <span id={optionLabelID()} class="interaction-card__option-label">{opt.label}</span>
                                    <Show when={description}>
                                      <span id={optionDescID()} class="interaction-card__option-desc">
                                        {description}
                                      </span>
                                    </Show>
                                  </Radio>
                                )
                              }}
                            </For>
                          </RadioGroup>
                        }
                      >
                        <div
                          class="interaction-card__options"
                          onFocusIn={(event) => {
                            const option = (event.target as Element | null)?.closest<HTMLElement>(".interaction-card__option")
                            option?.scrollIntoView({ block: "nearest", inline: "nearest" })
                          }}
                        >
                          <For each={opts}>
                            {(opt) => {
                              return (
                                <Checkbox
                                  class="interaction-card__option"
                                  name={`iq-${domIDPrefix()}-${qIdx()}`}
                                  checked={getSelected(qIdx()).includes(opt.value)}
                                  disabled={opt.disabled === true}
                                  readOnly={busy()}
                                  data-selected={getSelected(qIdx()).includes(opt.value) ? "true" : undefined}
                                  description={distinctOptionDescription(opt.label, opt.description)}
                                  onChange={() => toggleOption(qIdx(), opt.value, true)}
                                >
                                  <span class="interaction-card__option-label">{opt.label}</span>
                                </Checkbox>
                              )
                            }}
                          </For>
                        </div>
                      </Show>
                    </Show>
                    <Show when={allowCustom()}>
                      <TextField.Root variant="multiline" class="interaction-card__custom-field">
                        <AutoGrowTextarea
                          class="interaction-card__custom-input"
                          aria-labelledby={questionID()}
                          placeholder={t("interaction.custom_placeholder")}
                          rows={opts.length > 0 ? 1 : 3}
                          maxLines={6}
                          readOnly={busy()}
                          aria-busy={busy() || undefined}
                          value={customText()[qIdx()] ?? ""}
                          onKeyDown={(event) => {
                            if (!isFormSubmitShortcut(event, true)) return
                            event.preventDefault()
                            void submitAnswers()
                          }}
                          onInput={(event) => setCustomAt(qIdx(), event.currentTarget.value)}
                        />
                      </TextField.Root>
                    </Show>
                  </fieldset>
                )
              }}
            </For>
          </div>
        </Show>
        <Show when={remainingSeconds() !== undefined && automaticLabel()}>
          {(label) => (
            <div class="interaction-card__status" role="status" aria-live="polite" aria-atomic="true">
              {t("interaction.automatic_answer_countdown", {
                label: label(),
                seconds: remainingSeconds()!.toLocaleString(localeTag()),
              })}
            </div>
          )}
        </Show>
      </div>
      <div class="interaction-card__actions">
        <Show
          when={isPermission()}
          fallback={
            <>
              <Show when={questions().length > 0}>
                <span class="interaction-card__progress">
                  <span role="status" aria-live="polite" aria-atomic="true">
                    {t("interaction.question_progress", {
                      filled: filledQuestionCount().toLocaleString(localeTag()),
                      count: questions().length.toLocaleString(localeTag()),
                    })}
                  </span>
                  <Show when={deadline()?.kind === "expiry" && remainingSeconds() !== undefined}>
                    {" · "}
                    <Show when={!expired()} fallback={<span role="status">{t("interaction.expired")}</span>}>
                      <span role="timer" aria-label={iconLabel()} aria-atomic="true">
                        {formatDuration(remainingSeconds()! * 1_000)}
                      </span>
                    </Show>
                  </Show>
                </span>
              </Show>
              <Button
                type="button"
                variant="solid"
                size="md"
                tone="accent"
                data-action="answer"
                disabled={expired() || incompleteQuestions()}
                aria-disabled={busy() || undefined}
                aria-busy={busy() || undefined}
                onClick={submitAnswers}
              >
                {t("interaction.answer")}
              </Button>
              <Show when={!reconciliation()}>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  data-action="skip"
                  disabled={expired()}
                  aria-disabled={busy() || undefined}
                  aria-busy={busy() || undefined}
                  onClick={reject}
                >
                  {t("interaction.skip")}
                </Button>
              </Show>
            </>
          }
        >
          <Show when={review()}>
            {(items) => (
              <>
                <Button variant="outline" tone="neutral" size="md" type="button"
                  disabled={busy()} onClick={() => changeReview()}>
                  {t("permission.review_back")}
                </Button>
                <Button variant="solid" tone="accent" size="md" type="button"
                  disabled={busy() || !operationReady() || !reviewCurrent()} onClick={approveReview}>
                  {t("permission.review_once", { count: items().length.toLocaleString(localeTag()) })}
                </Button>
              </>
            )}
          </Show>
          <Show when={!review() && reviewable().length > 1}>
            <Button variant="outline" tone="neutral" size="md" type="button"
              class="permission-review-open" disabled={busy()}
              onClick={() => { if (reviewable().length > 1) changeReview(reviewable()) }}>
              {t("permission.review_open", { count: reviewable().length.toLocaleString(localeTag()) })}
            </Button>
          </Show>
          <For each={!review() && permissionChoices()}>
            {(decision, index) => (
              <Button
                type="button"
                variant={index() === 0 ? "solid" : "outline"}
                size="md"
                tone={index() === 0 ? "accent" : "neutral"}
                data-action={decision}
                aria-disabled={busy() || !operationReady() || undefined}
                aria-busy={busy() || !operationReady() || undefined}
                onClick={() => {
                  if (!busy() && operationReady()) void resolvePermission(decision)
                }}
              >
                {decision === "allow_project"
                  ? allowProjectLabel()
                  : t(`interaction.${decision}`)}
              </Button>
            )}
          </For>
          <Show when={!review() && props.interaction.payload?.choices?.includes("deny")}>
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="danger"
              data-action="reject"
              aria-disabled={busy() || undefined}
              aria-busy={busy() || undefined}
              onClick={reject}
            >
              {t("interaction.reject")}
            </Button>
          </Show>
        </Show>
      </div>
    </div>
  )
}

function domID(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9_-]+/g, "-")
}

function questionLabel(question: InteractionQuestion): string {
  const primary = typeof question.question === "string" ? question.question.trim() : ""
  const header = typeof question.header === "string" ? question.header.trim() : ""
  if (header && primary && !primary.startsWith(header)) return `${header}: ${primary}`
  if (primary) return primary
  return header
}
