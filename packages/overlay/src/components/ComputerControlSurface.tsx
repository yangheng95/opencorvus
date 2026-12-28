import { createEffect, createMemo, createRoot, createResource, createSignal, onCleanup, Show } from "solid-js"
import {
  getComputerOwnership,
  returnComputerControl,
  takeOverComputer,
  type ComputerIdentity, type ComputerOwner,
} from "../services/computer"
import { activeProjectDirectory } from "../services/project-directory"
import { captureApiAuthority } from "../services/api-state"
import { listenCompletedConversationTools } from "../services/subagent-conversation"
import { listenNativeControlChanges } from "../services/native-control-events"
import { t } from "../utils/i18n"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { formatErrorDetails } from "../utils/error-details"
import { Feedback } from "./ui/Feedback"

function createControl(identity: ComputerOwner) {
  const [status, { mutate, refetch }] = createResource(() => getComputerOwnership(identity))
  const result = () => status.error ? undefined : status()
  const ownership = () => {
    const current = result()
    return current?.kind === "active" ? current.ownership : undefined
  }
  const [operation, setOperation] = createSignal<"takeover" | "return">()
  const [operationError, setOperationError] = createSignal<{ kind: "takeover" | "return"; error: unknown }>()
  let refreshPending = false
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  function invalidate() {
    if (disposed) return
    if (operation()) refreshPending = true
    else if (result()?.kind !== "ended") void refetch()
  }
  const active = createMemo(() => Boolean(ownership()))
  createEffect(() => {
    if (active()) onCleanup(listenNativeControlChanges(identity, { kind: "computer", refresh: invalidate }))
  })
  onCleanup(listenCompletedConversationTools(
    identity.sessionID, ["computer_session", "computer_observe", "computer_act"], invalidate,
  ))

  async function run(kind: "takeover" | "return") {
    if (disposed || operation() || status.loading || !ownership()) return
    setOperation(kind)
    setOperationError()
    try {
      const result = await (kind === "takeover" ? takeOverComputer(identity) : returnComputerControl(identity))
      if (!disposed && !refreshPending) mutate(result)
    } catch (error) {
      if (!disposed) setOperationError({ kind, error })
    } finally {
      if (disposed) return
      setOperation()
      if (refreshPending) {
        refreshPending = false
        void refetch()
      }
    }
  }

  function refresh() {
    if (disposed || status.loading || operation()) return
    setOperationError()
    void refetch()
  }
  return { result, ownership, status, operation, operationError, run, refresh }
}

// Attach, status and escalation can all have visible cards for the same native
// session. Only mounted cards retain its state and completion subscription.
type SharedControl = ReturnType<typeof createControl> & { viewers: number; dispose: () => void }
const controls = new Map<string, SharedControl>()

function retainControl(identity: ComputerOwner): SharedControl {
  const key = JSON.stringify([identity.authority.revision, identity.directory, identity.sessionID, identity.computerID, identity.displayID])
  let control = controls.get(key)
  if (!control) {
    control = createRoot((dispose) => ({ ...createControl(identity), viewers: 0, dispose }))
    controls.set(key, control)
  }
  const shared = control
  shared.viewers++
  onCleanup(() => {
    if (--shared.viewers === 0) {
      controls.delete(key)
      shared.dispose()
    }
  })
  return shared
}

export function ComputerControlSurface(props: ComputerIdentity) {
  const control = createMemo(() => retainControl({
    authority: captureApiAuthority(), directory: activeProjectDirectory().trim(),
    sessionID: props.sessionID,
    computerID: props.computerID,
    displayID: props.displayID,
  }))
  const ownership = () => control().ownership()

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
        when={control().result()?.kind !== "ended" && control().result()?.kind !== "mismatch"}
        fallback={
          <div class="computer-control-surface__status" role="status">
            <Show when={control().result()?.kind === "mismatch"} fallback={<span>{t("computer.control.closed")}</span>}>
              <Feedback tone="warning" title={t("tool.native.wrong_session")}>
                {t("tool.native.wrong_session_hint")}
              </Feedback>
              <Button variant="outline" size="sm" tone="neutral" disabled={control().status.loading} onClick={() => control().refresh()}>
                {t("common.refresh")}
              </Button>
            </Show>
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
            {control().status.error
              ? t("common.error")
              : control().status.loading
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
                disabled={!ownership()}
                aria-disabled={Boolean(control().operation()) || control().status.loading || undefined}
                aria-busy={control().operation() === "takeover" || undefined}
                onClick={() => control().run("takeover")}
              >
                {control().operation() === "takeover" ? t("computer.control.switching") : t("computer.control.takeover")}
              </Button>
            }
          >
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              disabled={!ownership()}
              aria-disabled={Boolean(control().operation()) || control().status.loading || undefined}
              aria-busy={control().operation() === "return" || undefined}
              onClick={() => control().run("return")}
            >
              {control().operation() === "return" ? t("computer.control.switching") : t("computer.control.return")}
            </Button>
          </Show>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            aria-disabled={control().status.loading || Boolean(control().operation()) || undefined}
            aria-busy={control().status.loading || undefined}
            onClick={() => control().refresh()}
          >
            {t("common.refresh")}
          </Button>
        </div>
        <Show when={control().status.error}>
          {(error) => (
            <Feedback tone="error" details={formatErrorDetails(error())}>
              {t("computer.control.unavailable")}
            </Feedback>
          )}
        </Show>
        <Show when={control().operationError()}>
          {(issue) => (
            <Feedback
              tone="error"
              details={formatErrorDetails(issue().error)}
              title={t(issue().kind === "takeover" ? "computer.control.takeover" : "computer.control.return")}
            >
              {t("tool.native.batch_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={ownership()?.ownership === "agent" && ownership()?.freshObservationRequired}>
          <div class="computer-control-surface__notice">{t("computer.control.fresh_observation")}</div>
        </Show>
      </Show>
    </section>
  )
}
