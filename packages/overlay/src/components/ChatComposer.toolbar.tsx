import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor } from "solid-js"
import type { visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Popover } from "./ui/Popover"
import { Tooltip } from "./ui/Tooltip"
import { t } from "../utils/i18n"
import { canAcceptComposerAttachment } from "../services/composer-attachment-acceptance"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { ComposerModelSelector } from "./ComposerModelSelector"
import { ComposerReasoningSelector } from "./ComposerReasoningSelector"
import { ComposerPermissionControl } from "./ComposerPermissionControl"
import { ComposerReferenceSelector } from "./ComposerReferenceSelector"
import type { ChatComposerController } from "./ChatComposer.controller"
import { ComposerAttachmentLoaders } from "./ChatComposer.loaders"
import { type ChatComposerProps } from "./ChatComposer.contract"

export function ChatComposerToolbar(input: {
  composerProps: ChatComposerProps
  controller: ChatComposerController
  draftLaunchReferences: Accessor<ReturnType<typeof visibleComposerReferences>>
}) {
  const { composerProps: props, controller, draftLaunchReferences } = input
  const {
    composer: {
      busy, composerEnabled, toolbarLayout, overflowOpen, setOverflowOpen, launchModes, references, permissions,
      models, reasoning, text, attachments, setCaretPosition, uploadingCount, savingRunControl, parallelismFailure,
      runControlState,
    },
    attachments: { setQuestionExpiry, setParallelism, stopping, writeDraftText, pickerTarget, addFiles, addFolder },
    submission: {
      primaryAction, stopMode, stopLabel, stopDescription, sendDisabled, sendTitle, sendAriaLabel, sendLabel,
      launchModeOptions, selectedLaunchMode, activeLaunchModeOption, pickLaunchMode, toolbarContextLabel,
    },
    refs,
  } = controller
  const [loaderAnchor, setLoaderAnchor] = createSignal<HTMLElement>()
  const [loaderTrigger, setLoaderTrigger] = createSignal<HTMLButtonElement>()
  let sendStopButtonRef: HTMLButtonElement | undefined
  let alternateStop: HTMLButtonElement | undefined
  let pendingStopFocus: HTMLButtonElement | undefined
  let stopFocusFrame = 0
  let stopRequiresFreshClick = false
  onCleanup(() => {
    if (stopFocusFrame) window.cancelAnimationFrame(stopFocusFrame)
    stopFocusFrame = 0
  })
  createEffect((previous: { primary: boolean; alternate: boolean }) => {
    const primary = stopMode()
    const active = busy()
    const alternate = active && !primary
    if (!primary) stopRequiresFreshClick = false
    const retired = previous.alternate && !alternate ? alternateStop
      : previous.primary && !primary ? sendStopButtonRef : undefined
    if (retired) {
      const restore = pendingStopFocus === retired || document.activeElement === retired
      pendingStopFocus = undefined
      if (restore) {
        if (stopFocusFrame) window.cancelAnimationFrame(stopFocusFrame)
        stopFocusFrame = window.requestAnimationFrame(() => {
          stopFocusFrame = 0
          if (busy() !== active || stopMode() !== primary) return
          const focused = document.activeElement
          if (focused && focused !== document.body && focused !== retired) return
          const textarea = refs.textareaRef
          if (textarea?.isConnected && !textarea.disabled) textarea.focus({ preventScroll: true })
        })
      }
    }
    if (!alternate) alternateStop = undefined
    return { primary, alternate }
  }, { primary: false, alternate: false })
  const activeExpertSquadPackage = () =>
    props.launchContext.origin === "task-request" ? props.activeExpertSquadPackage : null
  const selectedReferenceCount = createMemo(() => {
    const selected = draftLaunchReferences()
    return new Set([
      ...selected.skillNames.map((name) => `skill:${name}`),
      ...selected.missionSkillNames.map((name) => `mission-skill:${name}`),
      ...selected.expertSquadIDs.map((id) => `squad:${id}`),
    ]).size
  })
  const referencesDisabled = () => !props.conversationActive && (!composerEnabled() || busy())
  const renderToolbarOptions = () => (
    <div class="composer-toolbar-options" data-presentation={toolbarLayout() === "overflow" ? "menu" : toolbarLayout()}>
      <Show when={!props.conversationActive}>
        <DropdownMenu.Root
          modal={false}
          open={launchModes.open()}
          onOpenChange={launchModes.set}
          placement="top-start"
          gutter={6}
          fitViewport
        >
          <DropdownMenu.Trigger
            as={Button}
            variant="outline"
            size="sm"
            tone="neutral"
            type="button"
            class="composer-launch-mode-trigger"
            data-ui="composer-launch-modes"
            data-selected-mode={selectedLaunchMode()}
            disabled={!composerEnabled() || busy()}
            title={`${activeLaunchModeOption().label} — ${activeLaunchModeOption().description}`}
            aria-label={`${t("chat.composer_mode_aria_label")}: ${activeLaunchModeOption().label}`}
          >
            <Icon name={activeLaunchModeOption().icon} size="compact" />
            <span class="composer-launch-mode-label">{activeLaunchModeOption().label}</span>
            <Icon class="composer-launch-mode-chevron" name="chevron-down" size="compact" aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="composer-attachment-menu composer-launch-mode-menu">
              <DropdownMenu.RadioGroup
                value={selectedLaunchMode()}
                onChange={pickLaunchMode}
                aria-label={t("chat.composer_mode_aria_label")}
              >
                <For each={launchModeOptions()}>
                  {(option) => (
                    <DropdownMenu.RadioItem
                      as="button"
                      type="button"
                      class="composer-attachment-menu-item composer-runtime-menu-item composer-permission-menu-item composer-launch-mode-menu-item"
                      data-ui={`composer-mode-${option.value}`}
                      value={option.value}
                      textValue={option.label}
                      title={option.description}
                    >
                      <Icon class="composer-runtime-menu-icon" name={option.icon} size="medium" />
                      <span class="composer-launch-mode-menu-copy">
                        <span class="composer-launch-mode-menu-title">{option.label}</span>
                        <span class="composer-launch-mode-menu-desc">{option.description}</span>
                      </span>
                      <Show when={selectedLaunchMode() === option.value}>
                        <Icon class="composer-permission-check" name="check" size="compact" aria-hidden="true" />
                      </Show>
                    </DropdownMenu.RadioItem>
                  )}
                </For>
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </Show>
      <ComposerPermissionControl disclosure={permissions} disabled={!composerEnabled()} />
      <ComposerModelSelector disclosure={models} disabled={!composerEnabled()} />
      <ComposerReasoningSelector disclosure={reasoning} disabled={!composerEnabled()} />
    </div>
  )

  return (
    <div ref={refs.toolbarRef} class="chat-compose-meta" data-layout={toolbarLayout()}>
      <div class="chat-compose-meta-left">
        <ComposerAttachmentLoaders
          draftTarget={!busy() && !attachments().length && !text() ? props.draftKey : undefined}
          intent={props.composerIntent}
          disabled={!props.conversationActive && !composerEnabled()}
          attachmentsDisabled={!canAcceptComposerAttachment() || uploadingCount() > 0}
          goalDisabled={!composerEnabled()}
          referencesDisabled={referencesDisabled()}
          referencesReadOnly={Boolean(props.conversationActive)}
          referenceCount={selectedReferenceCount()}
          referenceContextLabel={toolbarContextLabel()}
          referenceActivePackageName={activeExpertSquadPackage()?.name}
          anchorRef={setLoaderAnchor}
          triggerRef={setLoaderTrigger}
          parallelism={runControlState().parallelism}
          questionExpiry={runControlState().questionExpiry}
          runControlBusy={savingRunControl() !== null || !runControlState().writable}
          parallelismFailure={parallelismFailure()}
          onFiles={addFiles}
          pickerTarget={pickerTarget}
          onFolder={addFolder}
          onOpenReferences={() => references.openIt()}
          onParallelismChange={setParallelism}
          onQuestionExpiryChange={setQuestionExpiry}
          onGoal={props.onGoal}
        />
        <ComposerReferenceSelector
          disclosure={references}
          anchorRef={loaderAnchor}
          returnFocusRef={loaderTrigger}
          text={props.conversationActive ? "" : text()}
          onTextChange={(next) => {
            writeDraftText(next)
            setCaretPosition(next.length)
            queueMicrotask(() => refs.textareaRef?.setSelectionRange(next.length, next.length))
          }}
          skills={props.skills}
          missionSkills={props.missionSkills}
          expertSquads={props.expertSquads}
          expertSquadSearch={props.expertSquadSearch}
          referenceCatalogKey={props.referenceCatalogKey}
          referenceCatalogScopeKey={props.referenceCatalogScopeKey}
          catalogError={props.referenceCatalogError}
          onCatalogRetry={props.onReferenceCatalogRetry}
          onExpertSquadQuery={props.onExpertSquadQuery}
          onInstallMoreExpertSquads={props.onInstallMoreExpertSquads}
          onMarketExpertSquadQuery={props.onMarketExpertSquadQuery}
          onInstallMarketExpertSquad={props.onInstallMarketExpertSquad}
          launchReferences={props.conversationActive ? props.launchContext.references : draftLaunchReferences()}
          readOnly={Boolean(props.conversationActive)}
          activePackage={activeExpertSquadPackage()}
          referenceOrigin={props.launchContext.origin}
          contextLabel={toolbarContextLabel()}
          disabled={referencesDisabled()}
        />
        <Show when={toolbarLayout() === "overflow"} fallback={renderToolbarOptions()}>
          <Popover.Root
            open={overflowOpen()}
            onOpenChange={(open) => {
              if (!open) {
                permissions.close()
                models.close()
                reasoning.close()
              }
              setOverflowOpen(open)
            }}
            placement="top-start"
            gutter={8}
            fitViewport
          >
            <Popover.Trigger
              as={Button}
              ref={(element: HTMLButtonElement) => {
                refs.overflowTrigger = element
              }}
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              class="composer-overflow-trigger"
              aria-label={t("chat.composer_more_controls")}
              title={t("chat.composer_more_controls")}
            >
              <Icon name="more-horizontal" size="medium" />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                ref={(element) => {
                  refs.overflowContent = element
                }}
                class="composer-toolbar-popover"
                aria-label={t("chat.composer_more_controls")}
              >
                <strong class="composer-toolbar-popover-heading">{t("chat.composer_more_controls")}</strong>
                {renderToolbarOptions()}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </Show>
      </div>
      <div class="chat-compose-meta-right">
        <Show when={busy() && !stopMode()}>
          <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport disabled={!stopDescription()}>
            <Tooltip.Trigger
              as={Button}
              ref={(element) => { alternateStop = element }}
              id={props.stopID ?? "btnTaskInterrupt"}
              variant="ghost"
              size="icon"
              tone="danger"
              type="button"
              data-ui="composer-active-stop"
              data-busy="true"
              aria-disabled={stopping() || undefined}
              aria-busy={stopping() || undefined}
              aria-label={stopLabel()}
              onFocus={(event) => { pendingStopFocus = event.currentTarget }}
              onBlur={(event) => {
                if (busy() && !stopMode() && event.currentTarget === pendingStopFocus) pendingStopFocus = undefined
              }}
              onClick={(event) => {
                event.preventDefault()
                if (!stopping()) props.stopAction?.run()
              }}
            >
              <span class="chat-send-icon" aria-hidden="true">
                <Icon name="stop" size="medium" />
              </span>
              <span class="chat-send-label">{stopLabel()}</span>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content>{stopDescription()}</Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        </Show>
        {/* Send / Stop button */}
        <Tooltip.Root openDelay={160} placement="top" gutter={8} fitViewport disabled={!stopMode() || !stopDescription()}>
          <Tooltip.Trigger
            as={Button}
            ref={(element: HTMLButtonElement) => {
              sendStopButtonRef = element
            }}
            id={stopMode() ? (props.stopID ?? "btnTaskInterrupt") : (props.sendID ?? "chatSend")}
            variant="solid"
            size="icon"
            tone={stopMode() ? "danger" : "neutral"}
            type={stopMode() ? "button" : "submit"}
            data-ui={props.sendDataUI}
            data-busy={stopMode() ? "true" : undefined}
            data-mode={primaryAction()}
            disabled={!stopMode() && sendDisabled()}
            aria-disabled={(stopMode() && stopping()) || undefined}
            aria-busy={(stopMode() && stopping()) || undefined}
            title={sendTitle()}
            aria-label={sendAriaLabel()}
            onPointerDown={(e) => {
              if (stopMode() && e.detail <= 1) stopRequiresFreshClick = false
            }}
            onClick={(e) => {
              if (stopMode()) {
                e.preventDefault()
                if (stopRequiresFreshClick && e.detail > 1) return
                stopRequiresFreshClick = false
                if (document.activeElement === e.currentTarget) pendingStopFocus = e.currentTarget
                if (!stopping()) props.stopAction?.run()
              } else if (e.detail >= 1) {
                stopRequiresFreshClick = true
              }
            }}
          >
            <span class="chat-send-icon" aria-hidden="true">
              <Show when={stopMode()} fallback={<Icon name="arrow-up" size="medium" />}>
                <Icon name="stop" size="medium" />
              </Show>
            </span>
            <span class="chat-send-label">{sendLabel()}</span>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content>{stopDescription()}</Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
    </div>
  )
}
