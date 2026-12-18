import { createSignal, For, Show } from "solid-js"
import { openConfigDialog } from "../services/config-dialog-control"
import { formatErrorDetails } from "../services/diagnostics"
import { activeProjectDirectory } from "../services/project-directory"
import {
  dismissRsiBubble,
  rsiBubbleItems,
  setRsiBubbleHover,
} from "../services/rsi-events"
import {
  promoteRsiCommit,
  rollbackRsiGenome,
  type RsiAssetKind,
  type RsiGenomeEvolvedEvent,
} from "../services/rsi-genome"
import { t } from "../utils/i18n"
import { Badge, type BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

function shortSha(value: string): string {
  if (!value || value === "factory") return t("rsi.commit_factory")
  return value.slice(0, 8)
}

function actionBadgeTone(action: RsiGenomeEvolvedEvent["action"]): BadgeTone {
  switch (action) {
    case "activated":
    case "crystallized":
    case "promoted":
      return "ok"
    case "staged_l2":
      return "warn"
    case "pruned":
    case "manual_commit":
      return "accent"
    case "rolled_back":
      return "neutral"
    case "circuit_breaker_rollback":
      return "bad"
  }
}

function actionBadgeLabel(action: RsiGenomeEvolvedEvent["action"]): string {
  switch (action) {
    case "activated":
      return t("rsi.bubble.action.activated")
    case "staged_l2":
      return t("rsi.bubble.action.staged_l2")
    case "crystallized":
      return t("rsi.bubble.action.crystallized")
    case "pruned":
      return t("rsi.bubble.action.pruned")
    case "promoted":
      return t("rsi.bubble.action.promoted")
    case "rolled_back":
      return t("rsi.bubble.action.rolled_back")
    case "circuit_breaker_rollback":
      return t("rsi.bubble.action.circuit_breaker_rollback")
    case "manual_commit":
      return t("rsi.bubble.action.manual_commit")
  }
}

function moduleLabel(kind: RsiAssetKind): string {
  switch (kind) {
    case "prompt":
      return t("rsi.module.prompt")
    case "skill":
      return t("rsi.module.skill")
    case "micro_tool":
      return t("rsi.module.micro_tool")
    case "hook":
      return t("rsi.module.hook")
    case "meta":
      return t("rsi.module.meta")
  }
}

function EvolutionBubbleCard(props: { item: RsiGenomeEvolvedEvent }) {
  const [expanded, setExpanded] = createSignal(false)
  const [busy, setBusy] = createSignal<"rollback" | "approve" | null>(null)
  const [statusNote, setStatusNote] = createSignal<{ tone: "info" | "error"; text: string; detail?: string } | null>(
    null,
  )
  const [completed, setCompleted] = createSignal(false)

  const handleRollback = async () => {
    if (busy() || completed()) return
    setBusy("rollback")
    setStatusNote(null)
    try {
      const target = props.item.previousCommitSha || "last_known_good"
      const projectID = props.item.scope === "project" ? (props.item.projectID ?? undefined) : undefined
      const directory =
        props.item.scope === "project" && !projectID ? activeProjectDirectory().trim() || undefined : undefined
      await rollbackRsiGenome({
        scope: props.item.scope,
        target,
        expectedActiveCommit: props.item.commitSha,
        projectID,
        directory,
        reason: `Rolled back commit ${shortSha(props.item.commitSha)} from evolution bubble (${props.item.title})`,
      })
      setCompleted(true)
      setStatusNote({
        tone: "info",
        text: t("rsi.bubble.rolled_back_ok", { sha: shortSha(target) }),
      })
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: t("rsi.action_failed"),
        detail: formatErrorDetails(err),
      })
    } finally {
      setBusy(null)
    }
  }

  const handleApprove = async () => {
    if (busy() || completed()) return
    setBusy("approve")
    setStatusNote(null)
    try {
      const projectID = props.item.scope === "project" ? (props.item.projectID ?? undefined) : undefined
      const directory =
        props.item.scope === "project" && !projectID ? activeProjectDirectory().trim() || undefined : undefined
      await promoteRsiCommit({
        scope: props.item.scope,
        commitSha: props.item.commitSha,
        projectID,
        directory,
      })
      setCompleted(true)
      setStatusNote({
        tone: "info",
        text: t("rsi.staged.promoted"),
      })
    } catch (err) {
      setStatusNote({
        tone: "error",
        text: t("rsi.action_failed"),
        detail: formatErrorDetails(err),
      })
    } finally {
      setBusy(null)
    }
  }

  return (
    <article
      class="rsi-evolution-bubble"
      data-ui="rsi-evolution-bubble"
      data-action={props.item.action}
      data-commit={props.item.commitSha}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setRsiBubbleHover(props.item.eventID, true)}
      onMouseLeave={() => setRsiBubbleHover(props.item.eventID, false)}
      onFocusIn={() => setRsiBubbleHover(props.item.eventID, true)}
      onFocusOut={() => setRsiBubbleHover(props.item.eventID, false)}
    >
      <div class="rsi-evolution-bubble-head">
        <div class="rsi-evolution-bubble-badges">
          <Badge tone={actionBadgeTone(props.item.action)}>{actionBadgeLabel(props.item.action)}</Badge>
          <Badge tone={props.item.scope === "global" ? "accent" : "neutral"}>
            {props.item.scope === "global" ? t("rsi.scope.global") : t("rsi.scope.project")}
          </Badge>
          <Badge tone="neutral">{`T${props.item.tier}`}</Badge>
          <code class="rsi-evolution-bubble-sha">{shortSha(props.item.commitSha)}</code>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          tone="neutral"
          aria-label={t("common.close")}
          data-ui="rsi-bubble-dismiss"
          onClick={() => dismissRsiBubble(props.item.eventID)}
        >
          <Icon name="close" size="compact" />
        </Button>
      </div>

      <strong class="rsi-evolution-bubble-title">{props.item.title}</strong>

      <Show when={props.item.modules.length > 0}>
        <div class="rsi-evolution-bubble-modules">
          <For each={props.item.modules}>
            {(mod) => <Badge tone="neutral">{moduleLabel(mod)}</Badge>}
          </For>
          <Show when={props.item.changedAssets.length > 0}>
            <span class="rsi-genome-stat-meta">
              {t("rsi.bubble.files_changed", { count: props.item.changedAssets.length })}
            </span>
          </Show>
        </div>
      </Show>

      <div class="rsi-evolution-bubble-notes">
        <span class="rsi-evolution-bubble-notes-label">{t("rsi.version_notes.label")}</span>
        <p class="rsi-evolution-bubble-notes-body">{props.item.versionNotes}</p>
      </div>

      <Show when={props.item.changedAssets.length > 0}>
        <div class="rsi-evolution-bubble-expand">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            tone="neutral"
            onClick={() => setExpanded((prev) => !prev)}
          >
            <Icon name={expanded() ? "chevron-up" : "chevron-down"} size="compact" />
            <span>{expanded() ? t("rsi.bubble.hide_changes") : t("rsi.bubble.show_changes")}</span>
          </Button>
          <Show when={expanded()}>
            <ul class="rsi-evolution-bubble-file-list">
              <For each={props.item.changedAssets}>
                {(asset) => (
                  <li>
                    <Badge tone="neutral">{moduleLabel(asset.kind)}</Badge>
                    <code>{asset.key}</code>
                    <span class="rsi-genome-stat-meta">{asset.action}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </Show>

      <Show when={statusNote()}>
        {(note) => (
          <Feedback tone={note().tone} details={note().detail}>
            {note().text}
          </Feedback>
        )}
      </Show>

      <div class="rsi-evolution-bubble-actions">
        <Show when={props.item.canRollback && !completed()}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            tone="neutral"
            disabled={Boolean(busy())}
            data-ui="rsi-bubble-rollback"
            onClick={() => void handleRollback()}
          >
            <Icon name="rotate-left" size="compact" />
            <span>
              {t("rsi.bubble.rollback_prev", { sha: shortSha(props.item.previousCommitSha || "last_known_good") })}
            </span>
          </Button>
        </Show>

        <Show when={props.item.requiresApproval && !completed()}>
          <Button
            type="button"
            size="sm"
            variant="solid"
            tone="accent"
            disabled={Boolean(busy())}
            data-ui="rsi-bubble-approve"
            onClick={() => void handleApprove()}
          >
            <Icon name="check" size="compact" />
            <span>{t("rsi.staged.approve_promote")}</span>
          </Button>
        </Show>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          tone="accent"
          data-ui="rsi-bubble-open-settings"
          onClick={() => {
            void openConfigDialog("rsi")
          }}
        >
          <Icon name="git-fork" size="compact" />
          <span>{t("rsi.bubble.open_genome")}</span>
        </Button>
      </div>
    </article>
  )
}

export function RsiEvolutionBubbleHost() {
  return (
    <Show when={rsiBubbleItems().length > 0}>
      <section
        class="rsi-evolution-bubble-stack"
        data-ui="rsi-evolution-bubble-stack"
        aria-label={t("rsi.bubble.region_label")}
      >
        <For each={rsiBubbleItems()}>{(item) => <EvolutionBubbleCard item={item} />}</For>
      </section>
    </Show>
  )
}
