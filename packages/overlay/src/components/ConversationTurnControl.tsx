import { Show, createMemo, createSignal, onCleanup } from "solid-js"

import { formatErrorDetails, reportError } from "../services/diagnostics"
import type { CardModelUsage, CardNode, CardUsage } from "../store/card-tree"
import {
  formatDetailedCostUSD,
  formatTokenCount,
  formatUsageSummaryCost,
  turnUsageCostSummary,
  usageCostStatus,
} from "../utils/format-usage"
import { formatNumber, localeTag, t } from "../utils/i18n"
import { compactDetailStamp, fullStampWithRelative } from "../utils/time"
import { useNowTick } from "../services/clock"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { SegmentedControl, type SegmentedControlOption } from "./ui/SegmentedControl"
import { copyText } from "../services/clipboard"

const ALL_MODELS = "__all_models__"

function modelUsageKey(model: Pick<CardModelUsage, "providerID" | "modelID">): string {
  return JSON.stringify([model.providerID, model.modelID])
}

function formatInteger(value: number): string {
  return formatNumber(value)
}

export interface ConversationTurnControlProps {
  node: CardNode
  turnLabel?: string
  showFacts?: boolean
  copyText?: string
  traceOpen?: boolean
  onTraceToggle?: () => void
  agentSteerOpen?: boolean
  onAgentSteerToggle?: () => void
  forkTurnMode?: "before_message" | "through_message"
  onForkTurn?: () => Promise<void>
  rewindLabel?: string
  onRewindTurn?: () => Promise<void>
}

/** The sole bottom action and usage surface for one visible Conversation turn.
 * Structured and Tool cards retain `CardHeaderChrome`; ordinary turns never
 * mount both surfaces. */
export function ConversationTurnControl(props: ConversationTurnControlProps) {
  const now = useNowTick(15_000)
  const displayTime = () => props.node.latestMessageTime ?? props.node.time
  const [copyState, setCopyState] = createSignal<"idle" | "copied">("idle")
  const [copying, setCopying] = createSignal(false)
  const [forking, setForking] = createSignal(false)
  const [rewinding, setRewinding] = createSignal(false)
  const [selectedModelKey, setSelectedModelKey] = createSignal(ALL_MODELS)
  let copyFeedbackTimer: number | undefined
  let disposed = false

  onCleanup(() => {
    disposed = true
    if (copyFeedbackTimer !== undefined) window.clearTimeout(copyFeedbackTimer)
  })

  const usage = () => props.node.usage
  const models = () => usage()?.models ?? []
  const selectedModel = createMemo(() => {
    const key = selectedModelKey()
    if (key === ALL_MODELS) return undefined
    return models().find((model) => modelUsageKey(model) === key)
  })
  const selectedUsage = createMemo<CardUsage | CardModelUsage | undefined>(() => selectedModel() ?? usage())
  const selectorValue = () => (selectedModel() ? selectedModelKey() : ALL_MODELS)
  const modelOptions = createMemo<SegmentedControlOption<string>[]>(() => [
    { value: ALL_MODELS, label: t("chat.turn_usage_all_models") },
    ...models().map((model) => ({ value: modelUsageKey(model), label: model.display })),
  ])
  const hasUsage = () => {
    const value = usage()
    return !!value && (value.totalTokens > 0 || value.costUSD > 0)
  }
  const usageTriggerValue = () => {
    const value = usage()
    if (!value) return ""
    const summary = turnUsageCostSummary(value)
    if (usageCostStatus(summary) === "amount" && value.billing.pricedTokens > 0) {
      return formatDetailedCostUSD(value.costUSD)
    }
    return formatTokenCount(value.totalTokens, localeTag())
  }
  const usageTriggerAriaValue = () => {
    const value = usage()
    if (!value) return ""
    const summary = turnUsageCostSummary(value)
    if (usageCostStatus(summary) === "amount" && value.billing.pricedTokens > 0) {
      return formatDetailedCostUSD(value.costUSD)
    }
    const costLabel = formatUsageSummaryCost(summary, formatDetailedCostUSD)
    return `${formatInteger(value.totalTokens)} ${t("usage.table_tokens")} · ${costLabel}`
  }
  const selectedModelLabel = () => {
    const model = selectedModel()
    if (model) return model.display
    const count = models().length
    return count === 1 ? models()[0]?.display || "" : t("chat.turn_usage_model_count", { value: formatNumber(count) })
  }

  async function copyTurn(): Promise<void> {
    if (copying()) return
    const text = props.copyText?.trim() || ""
    if (!text) return
    if (copyFeedbackTimer !== undefined) window.clearTimeout(copyFeedbackTimer)
    setCopying(true)
    try {
      await copyText(text)
      if (disposed) return
      setCopyState("copied")
      copyFeedbackTimer = window.setTimeout(() => {
        if (disposed) return
        setCopyState("idle")
        copyFeedbackTimer = undefined
      }, 1200)
    } catch (error) {
      if (disposed) return
      reportError({
        id: `chat-message-copy:${props.node.id}`,
        title: t("common.error"),
        message: t("chat.message_copy_failed"),
        details: formatErrorDetails(error),
      })
    } finally {
      if (!disposed) setCopying(false)
    }
  }

  async function forkTurn(): Promise<void> {
    if (!props.onForkTurn || forking()) return
    setForking(true)
    try {
      await props.onForkTurn()
    } catch (error) {
      if (disposed) return
      reportError({
        id: `chat-turn-fork:${props.node.id}`,
        title: t("common.error"),
        message: t("fork.error.turn_failed"),
        details: formatErrorDetails(error),
      })
    } finally {
      if (!disposed) setForking(false)
    }
  }

  const forkLabel = () =>
    t(props.forkTurnMode === "before_message" ? "fork.turn.before_user" : "fork.turn.through_assistant")

  async function rewindTurn(): Promise<void> {
    if (!props.onRewindTurn || rewinding()) return
    setRewinding(true)
    try {
      await props.onRewindTurn()
    } catch (error) {
      if (disposed) return
      reportError({
        id: `chat-turn-rewind:${props.node.id}`,
        title: t("common.error"),
        message: t("rewind.turn.error_failed"),
        details: formatErrorDetails(error),
      })
    } finally {
      if (!disposed) setRewinding(false)
    }
  }

  const qualifyTurnAction = (label: string) => (props.turnLabel ? `${label} — ${props.turnLabel}` : label)

  const showFacts = () => props.showFacts !== false

  return (
    <div
      class={showFacts() ? "conversation-turn-control" : "conversation-turn-control conversation-turn-control--actions-only"}
      data-ui={showFacts() ? "conversation-turn-control" : "conversation-turn-actions"}
    >
      <div class="conversation-turn-control__actions">
        <Show when={props.copyText?.trim()}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            data-ui="conversation-turn-copy"
            data-state={copyState()}
            aria-label={qualifyTurnAction(t(copyState() === "copied" ? "chat.message_copied" : "chat.message_copy"))}
            aria-disabled={copying() || undefined}
            aria-busy={copying() || undefined}
            onClick={() => void copyTurn()}
          >
            <Icon name={copyState() === "copied" ? "check" : "copy"} />
          </Button>
        </Show>
        <Show when={props.onForkTurn}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            data-ui="conversation-turn-fork"
            data-fork-mode={props.forkTurnMode}
            aria-disabled={forking() || undefined}
            aria-busy={forking() || undefined}
            aria-label={qualifyTurnAction(forkLabel())}
            onClick={() => void forkTurn()}
          >
            <Icon name={forking() ? "loading" : "git-fork"} />
          </Button>
        </Show>
        <Show when={props.onRewindTurn}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            data-ui="conversation-turn-rewind"
            aria-disabled={rewinding() || undefined}
            aria-busy={rewinding() || undefined}
            aria-label={qualifyTurnAction(props.rewindLabel ?? t("rewind.turn.action"))}
            title={qualifyTurnAction(props.rewindLabel ?? t("rewind.turn.action"))}
            onClick={() => void rewindTurn()}
          >
            <Icon name={rewinding() ? "loading" : "rewind"} />
          </Button>
        </Show>
        <Show when={props.onTraceToggle}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            class="conversation-turn-control__trace"
            data-chrome="icon-action"
            data-ui="conversation-turn-trace"
            data-state={props.traceOpen ? "open" : "closed"}
            aria-expanded={props.traceOpen}
            aria-label={t("card.inspect_agent_trace")}
            onClick={() => props.onTraceToggle?.()}
          >
            <Icon name="log-lines" />
          </Button>
        </Show>
        <Show when={props.onAgentSteerToggle}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            class="conversation-turn-control__guidance"
            data-chrome="icon-action"
            data-ui="conversation-turn-guidance"
            aria-expanded={props.agentSteerOpen}
            aria-label={t("card.agent_reply_toggle")}
            onClick={() => props.onAgentSteerToggle?.()}
          >
            <Icon name="message" />
          </Button>
        </Show>
      </div>

      <Show when={showFacts()}>
        <div class="conversation-turn-control__facts">
        <Show when={hasUsage()}>
          <Popover.Root placement="top-start" gutter={7} slide={true} overflowPadding={8} fitViewport>
            <Popover.Trigger
              as={Button}
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              class="conversation-turn-control__usage-trigger"
              data-ui="conversation-turn-usage-trigger"
              aria-label={t("chat.turn_usage_aria", { value: usageTriggerAriaValue() })}
            >
              <Icon name="usage-metrics" />
              <span>{usageTriggerValue()}</span>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content class="conversation-turn-usage-popover" data-ui="conversation-turn-usage-popover">
                <div class="conversation-turn-usage-popover__heading">
                  <strong>{t("chat.turn_usage_title")}</strong>
                  <span>
                    {formatTokenCount(usage()!.totalTokens, localeTag())} {t("usage.table_tokens")} ·{" "}
                    {formatUsageSummaryCost(turnUsageCostSummary(usage()!), formatDetailedCostUSD)}
                  </span>
                </div>
                <Show when={models().length > 1}>
                  <SegmentedControl
                    class="conversation-turn-usage-popover__models"
                    options={modelOptions()}
                    value={selectorValue()}
                    size="sm"
                    ariaLabel={t("chat.turn_usage_select_model")}
                    onChange={setSelectedModelKey}
                  />
                </Show>
                <Show when={selectedUsage()}>
                  {(value) => (
                    <dl class="conversation-turn-usage-popover__rows">
                      <div>
                        <dt>{t("card.metadata_model")}</dt>
                        <dd>{selectedModelLabel()}</dd>
                      </div>
                      <div>
                        <dt>{t("chat.turn_usage_input")}</dt>
                        <dd>{formatInteger(value().inputTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("chat.turn_usage_output")}</dt>
                        <dd>{formatInteger(value().outputTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("chat.turn_usage_reasoning")}</dt>
                        <dd>{formatInteger(value().reasoningTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("chat.turn_usage_cache")}</dt>
                        <dd>
                          {formatInteger(value().cacheReadTokens)} / {formatInteger(value().cacheWriteTokens)}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("chat.turn_usage_total_tokens")}</dt>
                        <dd>{formatInteger(value().totalTokens)}</dd>
                      </div>
                      <div>
                        <dt>{t("chat.turn_usage_cost")}</dt>
                        <dd>{formatUsageSummaryCost(turnUsageCostSummary(value()), formatDetailedCostUSD)}</dd>
                      </div>
                    </dl>
                  )}
                </Show>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </Show>

        <Show when={hasUsage()}>
          <span class="conversation-turn-control__dot" aria-hidden="true" />
        </Show>

        <time
          class="conversation-turn-control__time"
          dateTime={new Date(displayTime()).toISOString()}
          aria-label={fullStampWithRelative(displayTime(), now())}
        >
          {compactDetailStamp(displayTime())}
        </time>
      </div>
      </Show>
    </div>
  )
}
