import { createResource, createSignal, onCleanup, Show } from "solid-js"
import {
  getComputerOwnership,
  returnComputerControl,
  takeOverComputer,
  type ComputerIdentity,
  type ComputerOwnership,
} from "../services/computer"
import { listenCompletedConversationTools } from "../services/subagent-conversation"
import { t } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ComputerControlSurface(props: ComputerIdentity) {
  const identity = () => ({
    sessionID: props.sessionID,
    ...(props.computerID ? { computerID: props.computerID } : {}),
    ...(props.displayID ? { displayID: props.displayID } : {}),
  })
  const [status, { mutate, refetch }] = createResource(identity, getComputerOwnership)
  const ownership = () => (status.error ? undefined : status())
  const [operation, setOperation] = createSignal<"takeover" | "return">()
  const [operationError, setOperationError] = createSignal("")

  onCleanup(
    listenCompletedConversationTools(() => props.sessionID, (tool) => {
      if (tool !== "computer_session" && tool !== "computer_observe" && tool !== "computer_act") return
      if (ownership() !== null) void refetch()
    }),
  )

  async function run(kind: "takeover" | "return", action: () => Promise<ComputerOwnership | null>) {
    setOperation(kind)
    setOperationError("")
    try {
      const result = await action()
      mutate(result)
    } catch (error) {
      setOperationError(message(error))
    } finally {
      setOperation()
    }
  }

  const effectiveScopeLabel = () => {
    const scope = ownership()?.effectiveScope
    if (scope === "desktop") return t("computer.control.scope_desktop")
    return t("computer.control.scope_window")
  }

  const activeTargetSummary = () => {
    const target = ownership()?.activeTarget
    if (!target) return ""
    return target.title ? `${target.appName} — ${target.title}` : target.appName
  }

  return (
    <section class="computer-control-surface" data-ui="computer-control-surface">
      <Show
        when={ownership() !== null}
        fallback={
          <div class="computer-control-surface__status" role="status">
            <span>{t("computer.control.closed")}</span>
            <span class="computer-control-surface__driver">{props.computerID}</span>
          </div>
        }
      >
        <div class="computer-control-surface__identity">
          <div>
            <span>{t("computer.control.computer")}</span>
            <strong>{ownership()?.sessionId || props.computerID || props.sessionID}</strong>
          </div>
          <div>
            <span>{t("computer.control.scope")}</span>
            <strong>{effectiveScopeLabel()}</strong>
          </div>
        </div>

        <Show when={activeTargetSummary()}>
          <div class="computer-control-surface__target">
            <span>{t("computer.control.target")}</span>
            <strong>{activeTargetSummary()}</strong>
          </div>
        </Show>

        <div class="computer-control-surface__status" data-owner={ownership()?.ownership}>
          <span class="computer-control-surface__status-dot" aria-hidden="true" />
          <span>
            {status.error
              ? t("computer.control.unavailable")
              : status.loading
                ? t("computer.control.loading")
                : ownership()?.ownership === "human"
                  ? t("computer.control.human_owned")
                  : t("computer.control.agent_owned")}
          </span>
          <Show when={ownership()?.effectiveScope}>
            <Badge tone={ownership()?.desktopUnlocked ? "warn" : "accent"}>{effectiveScopeLabel()}</Badge>
          </Show>
          <Show when={ownership()?.driverVersion}>
            {(version) => <span class="computer-control-surface__driver">cua {version()}</span>}
          </Show>
        </div>

        <div class="computer-control-surface__actions">
          <Show
            when={ownership()?.ownership === "human"}
            fallback={
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                disabled={Boolean(operation()) || status.loading || !ownership()}
                onClick={() => run("takeover", () => takeOverComputer(identity()))}
              >
                {operation() === "takeover" ? t("computer.control.switching") : t("computer.control.takeover")}
              </Button>
            }
          >
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              disabled={Boolean(operation()) || status.loading || !ownership()}
              onClick={() => run("return", () => returnComputerControl(identity()))}
            >
              {operation() === "return" ? t("computer.control.switching") : t("computer.control.return")}
            </Button>
          </Show>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            disabled={status.loading || Boolean(operation())}
            onClick={() => {
              setOperationError("")
              void refetch()
            }}
          >
            {t("common.refresh")}
          </Button>
        </div>
        <Show when={operationError()}>
          <div class="computer-control-surface__error" role="status">
            {operationError()}
          </div>
        </Show>
        <Show when={ownership()?.ownership === "agent" && ownership()?.freshObservationRequired}>
          <div class="computer-control-surface__notice">{t("computer.control.fresh_observation")}</div>
        </Show>
      </Show>
    </section>
  )
}
