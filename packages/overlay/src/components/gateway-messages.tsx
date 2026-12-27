import { createMemo, For, Match, Show, Switch } from "solid-js"
import { openConfigDialog } from "../services/config-dialog-control"
import {
  closeRsiGatewayConversation,
  parseRsiAssistantDisplay,
  resolveRsiUserActionKey,
  rsiReplayScores,
  type RsiAssistantDisplay,
} from "../services/rsi-gateway-conversation"
import type { RsiConversationMessage, RsiConversationSummary, RsiScope } from "../services/rsi-genome"
import { localeTag, t, tc } from "../utils/i18n"
import { formatTimestamp, reasonLabel } from "./settings/rsi-control"
import { formatRsiOutcomeNotes, parseRsiChangedAssets } from "./settings/rsi-presentation"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge, type BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

type Status = RsiConversationSummary["status"]
export const statusTone: Record<Status, BadgeTone> = {
  running: "accent",
  staged: "warn",
  activated: "ok",
  noop: "neutral",
  rejected: "warn",
  cancelled: "neutral",
  failed: "bad",
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export function scopeLabel(scope: RsiScope) {
  return t(scope === "global" ? "rsi.scope.global_short" : "rsi.scope.project_short")
}

export function historyTitle(item: RsiConversationSummary) {
  if (item.title && item.commitSha) return item.title
  if (["curate", "evolve", "crystallize", "prune", "qualify", "ablate"].includes(item.title))
    return t(`rsi.chat.mode.${item.title}`)
  return reasonLabel(item.reasonCode) ?? t(`rsi.chat.status.${item.status}`)
}

export function historyDetail(item: RsiConversationSummary) {
  return [t(item.automatic ? "rsi.chat.auto" : "rsi.chat.manual"), formatTimestamp(item.createdAt)].join(" · ")
}

function userAction(action: unknown, mode: unknown) {
  return t(resolveRsiUserActionKey(action, mode))
}

function decisionAction(action: string) {
  switch (action) {
    case "noop":
    case "request_evolution":
    case "propose":
    case "create":
    case "refine":
    case "crystallize_micro_tool":
      return t(`rsi.chat.decision.${action}`)
    default:
      return action
  }
}

function isMachineReasonCode(value?: string): boolean {
  return Boolean(value && /^[a-z]+(?:_[a-z0-9]+)+$/.test(value))
}

function DecisionBody(props: { decision: RsiAssistantDisplay; original: string }) {
  const result = () => props.decision
  const visibleReason = () => {
    const value = result().reason
    return value && !isMachineReasonCode(value) ? value : undefined
  }
  return (
    <>
      <Show when={result().verdict}>
        {(verdict) => (
          <Badge size="sm" tone={verdict() === "approved" ? "ok" : "warn"}>
            {t(`rsi.generation.critic_${verdict()}`)}
          </Badge>
        )}
      </Show>
      <Show when={result().action}>{(action) => <strong>{decisionAction(action())}</strong>}</Show>
      <Show when={result().title}>
        <strong>{result().title}</strong>
      </Show>
      <For each={[result().summary, result().hypothesis, result().versionNotes, visibleReason(), result().notes]}>
        {(field) => (
          <Show when={field}>
            <p>{field}</p>
          </Show>
        )}
      </For>
      <Show when={result().editPaths?.length}>
        <ul class="rsi-gw-paths">
          <For each={result().editPaths}>
            {(path) => (
              <li>
                <code>{path}</code>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Disclosure.Root>
        <Disclosure.Trigger>{t("rsi.chat.original")}</Disclosure.Trigger>
        <Disclosure.Content>
          <pre>{props.original}</pre>
        </Disclosure.Content>
      </Disclosure.Root>
    </>
  )
}

function AssistantTurn(props: { message: RsiConversationMessage }) {
  const msg = () => props.message
  const streaming = () => msg().status === "streaming"
  const display = createMemo(() => (streaming() ? null : parseRsiAssistantDisplay(msg())))
  const avatar = () =>
    msg().participant === "curator"
      ? "avatar-orchestrator"
      : msg().participant === "critic"
        ? "avatar-integrity"
        : "avatar-assistant"
  const error = () => msg().metadata.error
  return (
    <article class="rsi-gw-card rsi-gw-turn">
      <div class="rsi-gw-row">
        <Icon name={avatar()} size="medium" />
        <strong>{t(`rsi.chat.participant.${msg().participant}`)}</strong>
        <Show when={streaming()}>
          <Badge tone="accent" size="sm">
            {t("rsi.chat.streaming")}
          </Badge>
        </Show>
        <RsiInfoIcon
          label={t("rsi.chat.turn_details")}
          entries={[
            { label: t("rsi.chat.provider"), value: text(msg().metadata.modelProviderID), mono: true },
            { label: t("rsi.chat.model"), value: text(msg().metadata.modelID), mono: true },
            { label: t("rsi.chat.time"), value: formatTimestamp(msg().timeCreated) },
            { label: t("rsi.chat.mode_label"), value: display()?.mode ?? "" },
            { label: t("rsi.info.modules"), value: display()?.targetModules?.join(" · ") ?? "" },
            {
              label: t("rsi.info.reason_code"),
              value: isMachineReasonCode(display()?.reason) ? (display()?.reason ?? "") : "",
              mono: true,
            },
          ]}
        />
      </div>
      <Show when={msg().reasoning}>
        <Disclosure.Root defaultOpen={streaming()}>
          <Disclosure.Trigger>{t("rsi.chat.reasoning")}</Disclosure.Trigger>
          <Disclosure.Content>
            <p class="rsi-gw-reasoning">{msg().reasoning}</p>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
      <Show
        when={display()}
        fallback={
          <Show when={msg().content}>
            <p>{msg().content}</p>
          </Show>
        }
      >
        {(decision) => <DecisionBody decision={decision()} original={msg().content} />}
      </Show>
      <Show when={msg().status === "error" && !msg().content}>
        <Feedback tone="error">{text(error()) || JSON.stringify(error()) || t("rsi.chat.status.failed")}</Feedback>
      </Show>
    </article>
  )
}

function toolLabel(name: string) {
  switch (name) {
    case "list_genome_assets":
    case "read_genome_asset":
    case "inspect_evidence":
      return t(`rsi.chat.tool.${name}`)
    default:
      return name
  }
}

function ToolCall(props: { message: RsiConversationMessage }) {
  const metadata = () => props.message.metadata
  const status = () => props.message.status
  return (
    <Disclosure.Root variant="surface" class="rsi-gw-tool">
      <Disclosure.Trigger indicatorPosition="end">
        <Icon name="config-tool" size="compact" />
        <span>{toolLabel(text(metadata().toolName))}</span>
        <Badge size="sm" tone={status() === "error" ? "bad" : status() === "completed" ? "ok" : "accent"}>
          {t(`rsi.chat.tool.${status()}`)}
        </Badge>
      </Disclosure.Trigger>
      <Disclosure.Content>
        <For each={["input", "output", "error"]}>
          {(field) => (
            <Show when={metadata()[field] !== undefined}>
              <strong>{t(`rsi.chat.tool.${field}`)}</strong>
              <pre>{JSON.stringify(metadata()[field], null, 2)}</pre>
            </Show>
          )}
        </For>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

function Evaluation(props: { message: RsiConversationMessage }) {
  const meta = () => props.message.metadata
  const state = () => text(meta().planState)
  const scores = createMemo(() => rsiReplayScores(meta().reports))
  return (
    <article class="rsi-gw-card">
      <div class="rsi-gw-row">
        <strong>{t("rsi.chat.evaluation")}</strong>
        <Show when={state()}>
          <Badge tone={state() === "passed" ? "ok" : "warn"} size="sm">
            {t(`rsi.plan.${state()}`)}
          </Badge>
        </Show>
        <RsiInfoIcon
          label={t("rsi.info.plan_details")}
          entries={[
            { label: t("rsi.info.plan_id"), value: text(meta().replayPlanID), mono: true },
            { label: t("rsi.info.reason_code"), value: text(meta().planReason), mono: true },
            { label: t("rsi.chat.metrics"), value: JSON.stringify(meta().reports) ?? "", mono: true },
          ]}
        />
      </div>
      <div class="rsi-gw-row">
        <For each={scores()}>
          {(score) => (
            <span>
              {t(`rsi.chat.score.${score.side}`, {
                passed: score.passed.toLocaleString(localeTag()),
                total: score.total.toLocaleString(localeTag()),
              })}
            </span>
          )}
        </For>
      </div>
    </article>
  )
}

function Outcome(props: { message: RsiConversationMessage }) {
  const meta = () => props.message.metadata
  const reason = () => text(meta().reasonCode)
  const curation = () => ["curated_noop", "curated_no_qualified_evidence", "evolution_requested"].includes(reason())
  const explanation = () => reasonLabel(reason())
  const changedAssets = () => parseRsiChangedAssets(meta().changedAssets)
  const changes = () => {
    const assets = meta().changedAssets
    return Array.isArray(assets) ? assets.length : undefined
  }
  const outcomeNotes = () =>
    formatRsiOutcomeNotes(
      {
        title: text(meta().title),
        hypothesis: text(meta().hypothesis),
        versionNotes: text(meta().versionNotes),
        notesSource: text(meta().notesSource),
        changedAssets: changedAssets(),
      },
      t,
    )
  return (
    <article class="rsi-gw-card rsi-gw-outcome" data-state={text(meta().state)}>
      <div class="rsi-gw-row">
        <strong>{t("rsi.chat.outcome")}</strong>
        <Badge size="sm" tone={props.message.status === "error" ? "warn" : "neutral"}>
          {t(`rsi.operation.${text(meta().state)}`)}
        </Badge>
        <RsiInfoIcon
          label={t("rsi.info.operation_ids")}
          entries={[
            { label: t("rsi.info.operation_id"), value: props.message.operationID, mono: true },
            { label: t("rsi.info.reason_code"), value: reason(), mono: true },
            { label: t("rsi.info.commit"), value: text(meta().commitSha), mono: true },
          ]}
        />
      </div>
      <Show when={!curation() && text(meta().title)}>{(title) => <strong>{title()}</strong>}</Show>
      <Show when={explanation() && explanation() !== t(`rsi.operation.${text(meta().state)}`)}>
        <p>{explanation()}</p>
      </Show>
      <Show when={!curation() && outcomeNotes()}>{(notes) => <p>{notes()}</p>}</Show>
      <Show when={curation() && (text(meta().title) || text(meta().versionNotes))}>
        <Disclosure.Root>
          <Disclosure.Trigger>{t("rsi.chat.original")}</Disclosure.Trigger>
          <Disclosure.Content>
            <strong>{text(meta().title)}</strong>
            <p>{text(meta().versionNotes)}</p>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
      <Show when={changes() !== undefined}>
        <span>{tc("rsi.chat.files", changes()!, { count: changes()!.toLocaleString(localeTag()) })}</span>
      </Show>
      <Show when={reason() === "model_not_configured"}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          tone="neutral"
          onClick={() => {
            closeRsiGatewayConversation()
            void openConfigDialog("providers")
          }}
        >
          {t("rsi.chat.model_settings")}
        </Button>
      </Show>
    </article>
  )
}

export function ConversationMessage(props: { message: RsiConversationMessage; scope: RsiScope }) {
  const msg = () => props.message
  const mode = () => text(msg().metadata.mode)
  return (
    <Switch>
      <Match when={msg().role === "user"}>
        <article class="rsi-gw-card rsi-gw-user">
          <div class="rsi-gw-row">
            <Icon name="avatar-user" size="compact" />
            <strong>{t("rsi.chat.participant.user")}</strong>
            <span>{userAction(msg().metadata.action, mode())}</span>
          </div>
          <Show when={msg().content}>
            <p>{msg().content}</p>
          </Show>
        </article>
      </Match>
      <Match when={msg().kind === "request"}>
        <div class="rsi-gw-row rsi-gw-patrol">
          <Icon name="git-fork" size="compact" />
          <strong>{t("rsi.chat.patrol")}</strong>
          <span>{scopeLabel(props.scope)}</span>
          <Show when={mode()}>
            <span>{t(`rsi.chat.mode.${mode()}`)}</span>
          </Show>
          <Show when={msg().content}>
            <p>{msg().content}</p>
          </Show>
        </div>
      </Match>
      <Match when={msg().role === "assistant"}>
        <AssistantTurn message={msg()} />
      </Match>
      <Match when={msg().kind === "tool_call"}>
        <ToolCall message={msg()} />
      </Match>
      <Match when={msg().kind === "evaluation"}>
        <Evaluation message={msg()} />
      </Match>
      <Match when={msg().kind === "outcome"}>
        <Outcome message={msg()} />
      </Match>
    </Switch>
  )
}
