import { Feedback } from "../ui/Feedback"
import type { MissionSkillSettingsResponse } from "@opencorvus-ai/sdk"
import { Show, batch, createEffect, createMemo, createSignal, createUniqueId, onCleanup, untrack } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { invalidateReferenceCatalog } from "../../services/reference-catalog-refresh"
import { expertSquadSettingsScope, type ExpertSquadCatalogScopeState } from "../../services/expert-squad-scope"
import { ensureMissionSkillDirectory, loadMissionSkillSettings } from "../../services/mission-skill"
import { activeProjectDirectory } from "../../services/project-directory"
import {
  pathRevealFailureKey, pathRevealLabelKey, pathRevealNoticeKey, revealPath,
} from "../../services/workspace"
import { formatErrorDetails } from "../../utils/error-details"
import { t, tc } from "../../utils/i18n"
import { missionSkillDescription } from "../../utils/mission-skill-description"
import { Badge } from "../ui/Badge"
import { Disclosure } from "../ui/Disclosure"
import { Button } from "../ui/Button"
import { Icon } from "../ui/Icon"
import { copyText } from "../../services/clipboard"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsPanel, SettingsRow, SettingsSurface, SettingsToolbar, SettingsReferenceList } from "./layout"
import { createSettingsProjectFolderPicker } from "./SettingsProjectFolderButton"
import { MissionSkillCatalog, sourceLabel, type MissionSkillFilter, type MissionSkillSettingsItem } from "./MissionSkillCatalog"

type MissionSkillAction = "invocation" | "source" | "project-root" | "global-root"
type MissionSkillActionResult = { action: MissionSkillAction } & (
  | { status: "invocation-copied"; name: string }
  | { status: "path-copied"; label: Exclude<ReturnType<typeof pathRevealNoticeKey>, "">; path: string }
  | { status: "failed"; label: ReturnType<typeof pathRevealFailureKey> | "mission_skill.copy_failed"; cause: unknown }
)

function MissionSkillActionFeedback(props: { result: MissionSkillActionResult | undefined }) {
  return (
    <Show when={props.result}>
      {(value) => {
        const failure = () => {
          const result = value()
          return result.status === "failed" ? formatErrorDetails(result.cause) : undefined
        }
        const message = () => {
          const result = value()
          if (result.status === "failed") return t(result.label)
          if (result.status === "invocation-copied") return t("mission_skill.copied", { name: result.name })
          return t(result.label, { path: result.path })
        }
        return (
          <Feedback
            class="mission-skill-action-feedback"
            tone={value().status === "failed" ? "error" : "success"}
            details={failure()}
          >
            {message()}
          </Feedback>
        )
      }}
    </Show>
  )
}

function scopeIdentity(scope: ExpertSquadCatalogScopeState): string {
  if (scope.kind === "session") return `session:${scope.directory}:${scope.sessionID}`
  if (scope.kind === "project") return `project:${scope.directory}`
  if (scope.kind === "pending") return `pending:${scope.directory}:${scope.taskID}`
  return "unavailable"
}

function invocation(name: string): string {
  return `@mission(${JSON.stringify(name)})`
}

export default function MissionSkillPanel() {
  const directoryIDPrefix = createUniqueId()
  const projectRootTitleID = `${directoryIDPrefix}-project-title`
  const projectRootActionID = `${directoryIDPrefix}-project-action`
  const globalRootTitleID = `${directoryIDPrefix}-global-title`
  const globalRootActionID = `${directoryIDPrefix}-global-action`
  const directory = createMemo(() => activeProjectDirectory().trim())
  const currentScope = createMemo(expertSquadSettingsScope)
  const currentScopeIdentity = createMemo(() => `${captureApiAuthority().revision}:${scopeIdentity(currentScope())}`)
  const [catalog, setCatalog] = createSignal<MissionSkillSettingsResponse | null>(null)
  const [catalogIdentity, setCatalogIdentity] = createSignal("")
  const [selectedName, setSelectedName] = createSignal<string>()
  const detailOpen = () => selectedName() !== undefined
  const [query, setQuery] = createSignal("")
  const [filter, setFilter] = createSignal<MissionSkillFilter>("all")
  const [loading, setLoading] = createSignal(false)
  const [readFailure, setReadFailure] = createSignal<{ cause: unknown }>()
  const [actionResult, setActionResult] = createSignal<MissionSkillActionResult>()
  const [busyAction, setBusyAction] = createSignal<MissionSkillAction | null>(null)
  const resultFor = (action: MissionSkillAction) => {
    const current = actionResult()
    return current?.action === action ? current : undefined
  }
  let disposed = false
  let loadSequence = 0
  let operationGeneration = 0
  let focusGeneration = 0
  let refreshController: AbortController | undefined
  let panel: HTMLDivElement | undefined
  let detailSurface: HTMLDivElement | undefined
  let detailHeading: HTMLHeadingElement | undefined
  let searchInput: HTMLInputElement | undefined
  const abortRefresh = () => {
    refreshController?.abort()
    refreshController = undefined
  }
  const projectPicker = createSettingsProjectFolderPicker({
    directory,
    projectScopeTrigger: () => searchInput,
  })
  onCleanup(() => {
    disposed = true
    loadSequence++
    operationGeneration++
    focusGeneration++
    abortRefresh()
  })

  const scopedCatalog = createMemo(() => (catalogIdentity() === currentScopeIdentity() ? catalog() : null))
  const skills = createMemo(() => scopedCatalog()?.mission_skills ?? [])
  const catalogRow = (name: string) =>
    panel?.querySelector<HTMLButtonElement>(`[data-skill-name="${CSS.escape(name)}"]`) ?? undefined
  const selectedSkill = createMemo(() => {
    const name = selectedName()
    return name === undefined ? undefined : skills().find((skill) => skill.name === name)
  })

  function changeCatalogView(
    change: () => void,
    target: () => HTMLElement | null | undefined,
    { startAtTop = false }: { startAtTop?: boolean } = {},
  ) {
    const scope = currentScopeIdentity()
    const origin = document.activeElement
    const generation = ++focusGeneration
    change()
    queueMicrotask(() => {
      if (disposed || generation !== focusGeneration || currentScopeIdentity() !== scope || !panel?.isConnected) return
      if (document.activeElement !== origin && document.activeElement !== document.body) return
      const element = target()
      if (!element?.isConnected) return
      if (startAtTop) element.closest(".config-content")?.scrollTo({ top: 0 })
      element.focus({ preventScroll: startAtTop })
    })
  }

  function openDetail(name: string) {
    changeCatalogView(
      () => setSelectedName(name),
      () => selectedName() === name ? detailHeading : undefined,
      { startAtTop: true },
    )
  }

  function returnToCatalog() {
    const name = selectedName()
    if (name === undefined) return
    changeCatalogView(
      () => setSelectedName(undefined),
      () => !detailOpen() ? catalogRow(name) ?? searchInput : undefined,
    )
  }

  function operationIdentity(skillName: string): string {
    return `${currentScopeIdentity()}\u0000${skillName}`
  }

  function beginOperation(skillName: string) {
    const authority = captureApiAuthority()
    const generation = ++operationGeneration
    const identity = operationIdentity(skillName)
    setActionResult(undefined)
    return {
      authority,
      owns: () =>
        !disposed &&
        generation === operationGeneration &&
        operationIdentity(skillName) === identity &&
        isApiAuthorityCurrent(authority),
    }
  }

  function refreshReferences(retryTrigger?: HTMLButtonElement): void {
    if (scopeUnavailable() || loading()) return
    invalidateReferenceCatalog()
    void refresh(retryTrigger)
  }

  async function refresh(retryTrigger?: HTMLButtonElement): Promise<void> {
    if (disposed) return
    const scope = currentScope()
    const expectedIdentity = currentScopeIdentity()
    const authority = captureApiAuthority()
    abortRefresh()
    if (scope.kind === "unavailable") {
      loadSequence++
      setCatalog(null)
      setCatalogIdentity("")
      setLoading(false)
      setReadFailure(undefined)
      return
    }
    const controller = new AbortController()
    refreshController = controller
    const sequence = ++loadSequence
    const owns = () =>
      !disposed &&
      !controller.signal.aborted &&
      sequence === loadSequence && currentScopeIdentity() === expectedIdentity && isApiAuthorityCurrent(authority)
    setLoading(true)
    try {
      const next = await loadMissionSkillSettings({ ...scope, authority }, { signal: controller.signal })
      if (!owns()) return
      const accept = () =>
        batch(() => {
          setCatalog(next)
          setCatalogIdentity(expectedIdentity)
          setReadFailure(undefined)
        })
      const name = selectedName()
      const origin = document.activeElement
      const focusedSkillRemoved = origin && detailSurface?.contains(origin) && selectedSkill() &&
        !next.mission_skills.some((skill) => skill.name === name)
      if (origin && ((origin === retryTrigger && detailOpen()) || focusedSkillRemoved)) {
        changeCatalogView(accept, () => (!origin.isConnected && selectedName() === name ? detailHeading : undefined))
      } else {
        accept()
      }
    } catch (cause) {
      if (owns()) setReadFailure({ cause })
    } finally {
      if (refreshController === controller) refreshController = undefined
      if (owns()) setLoading(false)
    }
  }

  createEffect<string>((previousIdentity) => {
    const identity = currentScopeIdentity()
    if (identity === previousIdentity) return previousIdentity
    abortRefresh()
    setSelectedName(undefined)
    setReadFailure(undefined)
    operationGeneration += 1
    focusGeneration += 1
    setBusyAction(null)
    setActionResult(undefined)
    untrack(() => void refresh())
    return identity
  }, "")

  createEffect<string>((previousIdentity) => {
    const identity = operationIdentity(selectedSkill()?.name ?? "")
    if (identity === previousIdentity) return previousIdentity
    operationGeneration += 1
    setBusyAction(null)
    setActionResult(undefined)
    return identity
  }, "")

  async function openPath(target: string, skillName: string): Promise<void> {
    if (busyAction()) return
    const owner = beginOperation(skillName)
    setBusyAction("source")
    try {
      if (!owner.owns()) return
      const outcome = await revealPath(target)
      if (!owner.owns()) return
      const label = pathRevealNoticeKey(outcome)
      if (label) setActionResult({ action: "source", status: "path-copied", label, path: target })
    } catch (cause) {
      if (!owner.owns()) return
      setActionResult({ action: "source", status: "failed", label: pathRevealFailureKey(), cause })
    } finally {
      if (owner.owns()) setBusyAction(null)
    }
  }

  async function openRoot(source: "global" | "project"): Promise<void> {
    const scope = currentScope()
    if (scope.kind === "unavailable" || busyAction()) return
    const action = source === "project" ? "project-root" : "global-root"
    const owner = beginOperation(selectedSkill()?.name ?? "")
    setBusyAction(action)
    try {
      const target = await ensureMissionSkillDirectory({ ...scope, authority: owner.authority }, source)
      if (!owner.owns()) return
      const outcome = await revealPath(target)
      if (!owner.owns()) return
      const label = pathRevealNoticeKey(outcome)
      if (label) setActionResult({ action, status: "path-copied", label, path: target })
    } catch (cause) {
      if (!owner.owns()) return
      setActionResult({ action, status: "failed", label: pathRevealFailureKey(), cause })
    } finally {
      if (owner.owns()) setBusyAction(null)
    }
  }

  async function copyInvocation(skill: MissionSkillSettingsItem): Promise<void> {
    if (busyAction()) return
    const owner = beginOperation(skill.name)
    setBusyAction("invocation")
    try {
      if (!owner.owns()) return
      await copyText(invocation(skill.name))
      if (!owner.owns()) return
      setActionResult({ action: "invocation", status: "invocation-copied", name: skill.name })
    } catch (cause) {
      if (!owner.owns()) return
      setActionResult({ action: "invocation", status: "failed", label: "mission_skill.copy_failed", cause })
    } finally {
      if (owner.owns()) setBusyAction(null)
    }
  }

  const scopeUnavailable = () => currentScope().kind === "unavailable"
  const refreshBusy = () => !scopeUnavailable() && loading()

  return (
    <SettingsPanel
      ref={panel}
      class="general-panel mission-skill-panel"
      id="missionSkillBody"
      data-ui="mission-skill-settings"
      onKeyDown={(event) => {
        if (detailOpen()) handleInlineFormEscape(event, returnToCatalog)
      }}
    >
      <Show when={!detailOpen()}>
        <SettingsToolbar>
          <p class="mission-skill-intro">{t("mission_skill.intro")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            data-ui="mission-skill-refresh"
            disabled={scopeUnavailable()}
            aria-disabled={refreshBusy() || undefined}
            aria-busy={refreshBusy() || undefined}
            onClick={() => refreshReferences()}
          >
            <Icon name={loading() ? "loading" : "refresh"} />
            {t(refreshBusy() ? (readFailure() ? "common.retrying" : "common.loading") : "common.refresh")}
          </Button>
        </SettingsToolbar>
      </Show>

      <Show when={detailOpen() && loading() && scopedCatalog() && !readFailure()}>
        <Feedback tone="info" aria-busy="true">
          {t("mission_skill.detail_refreshing_retained")}
        </Feedback>
      </Show>
      <Show when={readFailure()}>
        {(failure) => (
          <Feedback
            tone="error"
            data-ui="mission-skill-error"
            details={formatErrorDetails(failure().cause)}
            actions={
              <Show when={detailOpen()}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  aria-disabled={refreshBusy() || undefined}
                  aria-busy={refreshBusy() || undefined}
                  onClick={(event) => refreshReferences(event.currentTarget)}
                >
                  <Icon name={refreshBusy() ? "loading" : "refresh"} />
                  {t(refreshBusy() ? "common.retrying" : "common.retry")}
                </Button>
              </Show>
            }
          >
            {t(scopedCatalog() ? "mission_skill.load_failed_retained" : "mission_skill.load_failed")}
          </Feedback>
        )}
      </Show>
      <Show when={!detailOpen()}>
        <MissionSkillCatalog
          scopedCatalog={scopedCatalog}
          skills={skills}
          scopeUnavailable={scopeUnavailable}
          loading={loading}
          readFailure={readFailure}
          projectPicker={projectPicker}
          query={query}
          setQuery={setQuery}
          filter={filter}
          setFilter={setFilter}
          openDetail={openDetail}
          panel={() => panel}
          searchInput={() => searchInput}
          inputRef={(element) => { searchInput = element }}
        />
      </Show>

      <Show when={selectedName()}>
        {(name) => (
          <>
            <div class="settings-detail-toolbar">
              <Button
                class="s-detail-back"
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                onClick={returnToCatalog}
              >
                <Icon name="nav-back" />
                {t("settings.back_to_list")}
              </Button>
            </div>
            <SettingsSurface ref={detailSurface} class="mission-skill-detail" data-ui="mission-skill-detail">
                <header class="mission-skill-detail-head">
                  <div>
                    <span>{t("mission_skill.detail_eyebrow")}</span>
                    <h3 ref={detailHeading} tabIndex={-1}>{name()}</h3>
                  </div>
                  <Show when={selectedSkill()}>
                    {(skill) => <Badge tone="accent">{sourceLabel(skill().source)}</Badge>}
                  </Show>
                </header>
                <Show
                  when={selectedSkill()}
                  fallback={<Feedback tone="warning">{t("mission_skill.detail_unavailable")}</Feedback>}
                >
                  {(skill) => (
                    <>
                      <p class="mission-skill-detail-description">{missionSkillDescription(skill())}</p>
                      <div class="mission-skill-detail-section mission-skill-invocation">
                        <strong>{t("mission_skill.invoke_title")}</strong>
                        <code>{invocation(skill().name)}</code>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          data-ui="mission-skill-copy"
                          aria-disabled={busyAction() !== null || undefined}
                          aria-busy={busyAction() === "invocation" || undefined}
                          onClick={() => void copyInvocation(skill())}
                        >
                          <Icon name="copy" />
                          {t("mission_skill.copy_invocation")}
                        </Button>
                        <MissionSkillActionFeedback result={resultFor("invocation")} />
                      </div>
                      <Disclosure.Root class="mission-skill-detail-section">
                        <Disclosure.Trigger>
                          {tc("mission_skill.tools_count", skill().required_tools.length)}
                        </Disclosure.Trigger>
                        <Disclosure.Content>
                          <SettingsReferenceList values={skill().required_tools} />
                        </Disclosure.Content>
                      </Disclosure.Root>
                      <Show when={skill().location}>
                        {(location) => (
                          <div class="mission-skill-detail-section">
                            <strong>{t("mission_skill.source_location")}</strong>
                            <code class="mission-skill-path">{location()}</code>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              tone="neutral"
                              data-ui="mission-skill-open-source"
                              aria-disabled={busyAction() !== null || undefined}
                              aria-busy={busyAction() === "source" || undefined}
                              onClick={() => void openPath(location(), skill().name)}
                            >
                              <Icon name="folder-open" />
                              {t(pathRevealLabelKey())}
                            </Button>
                            <MissionSkillActionFeedback result={resultFor("source")} />
                          </div>
                        )}
                      </Show>
                    </>
                  )}
                </Show>
            </SettingsSurface>
          </>
        )}
      </Show>

      <Show when={!detailOpen() ? scopedCatalog() : null}>
        {(current) => (
          <Disclosure.Root class="mission-skill-directories-disclosure">
            <Disclosure.Trigger indicatorPosition="end">{t("mission_skill.directories_title")}</Disclosure.Trigger>
            <Disclosure.Content>
              <p class="mission-skill-boundary-copy">{t("mission_skill.directories_intro")}</p>
              <SettingsSurface>
                <SettingsRow
                  title={<span id={projectRootTitleID}>{t("mission_skill.source.project")}</span>}
                  desc={current().roots.project}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="mission-skill-open-project-root"
                      aria-labelledby={`${projectRootActionID} ${projectRootTitleID}`}
                      aria-disabled={busyAction() !== null || undefined}
                      aria-busy={busyAction() === "project-root" || undefined}
                      onClick={() => void openRoot("project")}
                    >
                      <Icon name="folder-open" />
                      <span id={projectRootActionID}>{t(pathRevealLabelKey())}</span>
                    </Button>
                  }
                />
                <MissionSkillActionFeedback result={resultFor("project-root")} />
                <SettingsRow
                  title={<span id={globalRootTitleID}>{t("mission_skill.source.global")}</span>}
                  desc={current().roots.global}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      data-ui="mission-skill-open-global-root"
                      aria-labelledby={`${globalRootActionID} ${globalRootTitleID}`}
                      aria-disabled={busyAction() !== null || undefined}
                      aria-busy={busyAction() === "global-root" || undefined}
                      onClick={() => void openRoot("global")}
                    >
                      <Icon name="folder-open" />
                      <span id={globalRootActionID}>{t(pathRevealLabelKey())}</span>
                    </Button>
                  }
                />
                <MissionSkillActionFeedback result={resultFor("global-root")} />
              </SettingsSurface>
            </Disclosure.Content>
          </Disclosure.Root>
        )}
      </Show>
    </SettingsPanel>
  )
}
