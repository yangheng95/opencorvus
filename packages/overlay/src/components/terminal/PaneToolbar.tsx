import { isFormSubmitShortcut, isPlainEscapeKey } from "../../utils/keyboard"
import { Key } from "@solid-primitives/keyed"
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { fileWorkbenchRevision, workspaceFileChangeRevision } from "../../services/file-workbench"
import { terminalProfileIconName, type TerminalProfileInfo } from "../../services/pty"
import { formatTerminalCommandBlockForChat, sendContextToChat } from "../../services/right-dock-chat-bridge"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Icon } from "../ui/Icon"
import { Popover } from "../ui/Popover"
import { SelectControl } from "../ui/SelectControl"
import { TextField } from "../ui/TextField"
import {
  DEFAULT_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE, TERMINAL_QUICK_COMMANDS,
  canRunTerminalCommand, sharedTerminalFontSize, type TerminalPaneProps,
} from "./model"
import { type createTerminalPaneController } from "./controller"
import { loadProjectPackageScripts } from "./panel"
import { TerminalSnippets } from "./snippets"

// The dropdown portal owns this read. Reopening also picks up edits made by
// other tools while the terminal process and its history stay mounted.
function ProjectScripts(props: { directory: string; onRun: (command: string) => void }) {
  type Project = NonNullable<Awaited<ReturnType<typeof loadProjectPackageScripts>>>
  const [project, setProject] = createSignal<Project | null>()
  createEffect(on(
    () => [props.directory, captureApiAuthority().revision, fileWorkbenchRevision(), workspaceFileChangeRevision()] as const,
    ([directory]) => {
      if (!directory) {
        setProject(null)
        return
      }
      setProject(undefined)
      const authority = captureApiAuthority()
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      void loadProjectPackageScripts(directory, authority, controller.signal)
        .catch(() => undefined)
        .then(parsed => {
          if (controller.signal.aborted || !isApiAuthorityCurrent(authority)) return
          setProject(parsed?.scripts.length ? parsed : null)
        })
    },
  ))
  return (
    <>
      <Show when={project() === undefined}>
        <div class="right-dock-menu-heading">{t("common.loading")}</div>
      </Show>
      <Show when={project()} keyed>
        {(manifest) => (
          <>
            <div class="right-dock-menu-heading">{t("terminal.package_scripts")}</div>
            <For each={manifest.scripts}>
              {(item) => (
                <DropdownMenu.Item
                  as="button"
                  type="button"
                  class="right-dock-menu-item terminal-panel__script-item"
                  data-ui="terminal-script-item"
                  aria-label={t("terminal.run_script") + " · " + item.name}
                  title={item.command}
                  onSelect={() => props.onRun(`${manifest.runner} run ${item.name}`)}
                >
                  <Icon name="run" size="compact" />
                  <span class="terminal-panel__script-name">{item.name}</span>
                  <span class="terminal-panel__script-cmd">{item.command}</span>
                </DropdownMenu.Item>
              )}
            </For>
            <DropdownMenu.Separator />
          </>
        )}
      </Show>
    </>
  )
}

export function PaneToolbar(input: {
  pane: TerminalPaneProps
  controller: ReturnType<typeof createTerminalPaneController>
}) {
  const props = input.pane
  const {
    blocks, historyOpen, setHistoryOpen, profiles, selectedProfileID, customTitle, setCustomTitle,
    renaming, renameDraft, setRenameDraft, status, searchOpen, hasSelection, clearTerminal,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, currentDirectory,
    shortDirectory, activeProfile, resolvedTitle, openRename, finishRename, sendTerminalToChat,
    outputOwner, copyTerminalSelection, startSession, replaceSession, toggleSearch, statusLabel, bindings,
  } = input.controller

  let pendingCloseFocus: "rename" | "terminal" | null = null
  let moreMenuContentEl: HTMLElement | undefined
  const canRun = () => canRunTerminalCommand(status())
  const [scriptsOpen, setScriptsOpen] = createSignal(false)
  createEffect(() => {
    if (!canRun() || !props.focused || !props.active()) setScriptsOpen(false)
  })

  return (
    <Show when={props.focused}>
      <Portal mount={props.toolbar}>
        <header class="terminal-panel__toolbar">
          <div class="terminal-panel__identity">
            <span
              class="terminal-panel__status-dot"
              data-status={status()}
              title={statusLabel()}
              aria-hidden="true"
            />
            <Show
              when={!renaming()}
              fallback={
                <TextField.Root size="sm" class="terminal-panel__rename-field">
                  <TextField.Input
                    ref={(el) => {
                      bindings.renameInputRef = el
                    }}
                    data-ui="terminal-rename-input"
                    spellcheck={false}
                    autocomplete="off"
                    value={renameDraft()}
                    aria-label={t("terminal.rename")}
                    onInput={(event) => setRenameDraft(event.currentTarget.value)}
                    onBlur={() => void finishRename("blur")}
                    onKeyDown={(event) => {
                      if (isFormSubmitShortcut(event, false)) {
                        event.preventDefault()
                        void finishRename("submit")
                      } else if (isPlainEscapeKey(event)) {
                        event.preventDefault()
                        event.stopPropagation()
                        void finishRename("cancel")
                      }
                    }}
                  />
                </TextField.Root>
              }
            >
              <Show
                when={profiles().length > 1}
                fallback={
                  <span class="terminal-panel__profile-label" onDblClick={openRename} title={t("terminal.rename")}>
                    <Icon name={terminalProfileIconName(activeProfile()?.icon)} size="compact" />
                    <span>{resolvedTitle()}</span>
                  </span>
                }
              >
                <SelectControl<TerminalProfileInfo>
                  class="terminal-panel__profile-select"
                  options={profiles()}
                  value={activeProfile()}
                  optionValue="id"
                  optionTextValue="label"
                  disallowEmptySelection
                  ariaLabel={t("terminal.profile_select")}
                  renderValue={(selected) => (
                    <span class="terminal-panel__profile-value">
                      <Icon name={terminalProfileIconName(selected?.icon)} size="compact" />
                      <span>{customTitle() || selected?.label || t("right_dock.tool.terminal")}</span>
                    </span>
                  )}
                  renderOptionLabel={(option) => (
                    <span class="terminal-panel__profile-option">
                      <Icon name={terminalProfileIconName(option.icon)} size="compact" />
                      <span>{option.label}</span>
                    </span>
                  )}
                  onChange={(next) => {
                    if (!next || next.id === selectedProfileID()) return
                    void replaceSession(next.id, { clearCustomTitle: true })
                  }}
                />
              </Show>
            </Show>
            <Show when={shortDirectory()}>
              {(dirName) => (
                <span class="terminal-panel__cwd" title={currentDirectory()}>
                  {dirName()}
                </span>
              )}
            </Show>
            <Show when={status() !== "running"}>
              <span class="terminal-panel__status-text">{statusLabel()}</span>
            </Show>
          </div>
          <div class="terminal-panel__actions">
            <Show when={props.onNewTerminal}>
              {(onNew) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="terminal-new"
                  title={t("terminal.new")}
                  aria-label={t("terminal.new")}
                  onClick={() => onNew()()}
                >
                  <Icon name="plus" size="compact" />
                </Button>
              )}
            </Show>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-split-toggle"
              aria-pressed={props.split}
              aria-label={t(props.split ? "terminal.close_split" : "terminal.split")}
              title={t(props.split ? "terminal.close_split" : "terminal.split") + " (Ctrl+Shift+5)"}
              onClick={props.toggleSplit}
            >
              <Icon name="panel-right" size="compact" />
            </Button>
            <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport open={scriptsOpen()} onOpenChange={setScriptsOpen}>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-scripts-menu"
                disabled={!canRun()}
                title={t("terminal.run_menu")}
                aria-label={t("terminal.run_menu")}
              >
                <Icon name="run" size="compact" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  class="right-dock-menu terminal-panel__scripts-menu"
                  data-ui="terminal-scripts-list"
                >
                  <TerminalSnippets onRun={runCommandInTerminal} />
                  <DropdownMenu.Separator />
                  <ProjectScripts directory={currentDirectory()} onRun={runCommandInTerminal} />
                  <div class="right-dock-menu-heading">{t("terminal.quick_commands")}</div>
                  <For each={TERMINAL_QUICK_COMMANDS}>
                    {(item) => (
                      <DropdownMenu.Item
                        as="button"
                        type="button"
                        class="right-dock-menu-item terminal-panel__script-item"
                        data-ui="terminal-quick-command"
                        data-command-id={item.id}
                        title={item.command}
                        onSelect={() => runCommandInTerminal(item.command)}
                      >
                        <Icon name="terminal" size="compact" />
                        <span class="terminal-panel__script-name">{t(item.labelKey)}</span>
                        <span class="terminal-panel__script-cmd">{item.command}</span>
                      </DropdownMenu.Item>
                    )}
                  </For>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <Popover.Root
              open={historyOpen()}
              onOpenChange={setHistoryOpen}
              placement="bottom-end"
              gutter={4}
              fitViewport
            >
              <Popover.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                class="terminal-panel__history-toggle"
                data-ui="terminal-commands-toggle"
                title={t("terminal.recent_commands")}
                aria-label={t("terminal.recent_commands")}
              >
                <Icon name="scheduled" size="compact" />
                <Show when={blocks().length}>
                  <span>{blocks().length.toLocaleString(localeTag())}</span>
                </Show>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  class="terminal-panel__history"
                  data-ui="terminal-commands-popover"
                  aria-label={t("terminal.recent_commands")}
                >
                  <header>
                    <strong>{t("terminal.recent_commands")}</strong>
                    <Button
                      type="button"
                      variant="ghost"
                      size="mini"
                      tone="neutral"
                      disabled={!blocks().length}
                      onClick={() => bindings.capture?.clear()}
                    >
                      {t("terminal.clear_history")}
                    </Button>
                  </header>
                  <Key each={blocks()} by="id" fallback={<p>{t("terminal.no_commands")}</p>}>
                    {(block) => (
                      <article class="terminal-panel__command">
                        <div class="terminal-panel__command-row">
                          <span
                            class="terminal-panel__command-code"
                            data-status={block().exitCode === null ? "unknown" : block().status}
                          >
                            {block().status === "running"
                              ? t("terminal.status.running")
                              : block().exitCode == null
                                ? t("terminal.no_exit_code")
                                : block().exitCode.toLocaleString(localeTag())}
                          </span>
                          <code>{block().command}</code>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            tone="neutral"
                            data-ui="terminal-command-rerun"
                            disabled={!canRun() || /[\x00-\x1f\x7f]/.test(block().command)}
                            title={t("terminal.rerun")}
                            aria-label={t("terminal.rerun")}
                            onClick={() => {
                              const command = block().command
                              setHistoryOpen(false)
                              runCommandInTerminal(command)
                            }}
                          >
                            <Icon name="run" size="compact" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            tone="neutral"
                            data-ui="terminal-command-send-chat"
                            title={t("terminal.send_command")}
                            aria-label={t("terminal.send_command")}
                            onClick={() => {
                              const context = formatTerminalCommandBlockForChat({
                                ...block(),
                                title: resolvedTitle(),
                              })
                              setHistoryOpen(false)
                              sendContextToChat(context)
                            }}
                          >
                            <Icon name="quotation" size="compact" />
                          </Button>
                        </div>
                        <Show when={block().output.trim()}>
                          <pre>{block().output.trimEnd().slice(-600)}</pre>
                        </Show>
                      </article>
                    )}
                  </Key>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <Show when={copiedSelection()}>
              <span class="terminal-panel__copy-status" role="status" aria-live="polite" data-ui="terminal-copy-status">
                {t("common.copied")}
              </span>
            </Show>
            <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-more-menu"
                title={t("common.more")}
                aria-label={t("common.more")}
              >
                <Icon name="more-horizontal" size="compact" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  ref={(el: HTMLElement) => {
                    moreMenuContentEl = el
                  }}
                  class="right-dock-menu"
                  data-ui="terminal-more-list"
                  onCloseAutoFocus={(event) => {
                    const targetAction = pendingCloseFocus
                    if (!targetAction) return
                    pendingCloseFocus = null
                    event.preventDefault()
                    queueMicrotask(() => {
                      if (targetAction === "rename") {
                        const target = bindings.renameInputRef
                        if (!target?.isConnected) return
                        target.focus({ preventScroll: true })
                        target.select()
                        return
                      }
                      if (!props.active() || !props.focused) return
                      const active = document.activeElement
                      const focusOwnedByMenuOrIdle =
                        !active ||
                        active === document.body ||
                        active === document.documentElement ||
                        Boolean(moreMenuContentEl?.contains(active)) ||
                        props.toolbar.contains(active)
                      if (focusOwnedByMenuOrIdle) {
                        bindings.restoreTerminalFocus(undefined, { explicit: true })
                      }
                    })
                  }}
                >
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-copy"
                    data-mode={hasSelection() ? "selection" : "output"}
                    disabled={!outputOwner()}
                    onSelect={copyTerminalSelection}
                  >
                    <Icon name={copiedSelection() ? "check" : "copy"} size="compact" />
                    <span>
                      {t(
                        copiedSelection()
                          ? "common.copied"
                          : hasSelection()
                            ? "common.copy"
                            : "terminal.copy_recent_output",
                      )}
                    </span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-rename"
                    onSelect={() => {
                      pendingCloseFocus = "rename"
                      openRename()
                    }}
                  >
                    <Icon name="edit" size="compact" />
                    <span>{t("terminal.rename")}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <div class="right-dock-menu-heading">
                    {t("terminal.font_size", { size: sharedTerminalFontSize().toLocaleString(localeTag()) })}
                  </div>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-font-increase"
                    disabled={sharedTerminalFontSize() >= MAX_TERMINAL_FONT_SIZE}
                    onSelect={() => adjustTerminalFontSize(1)}
                  >
                    <Icon name="zoom-in" size="compact" />
                    <span>{t("terminal.font_increase")}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+=</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-font-decrease"
                    disabled={sharedTerminalFontSize() <= MIN_TERMINAL_FONT_SIZE}
                    onSelect={() => adjustTerminalFontSize(-1)}
                  >
                    <Icon name="zoom-out" size="compact" />
                    <span>{t("terminal.font_decrease")}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+-</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-font-reset"
                    disabled={sharedTerminalFontSize() === DEFAULT_TERMINAL_FONT_SIZE}
                    onSelect={resetTerminalFontSize}
                  >
                    <Icon name="refresh" size="compact" />
                    <span>{t("terminal.font_reset", { size: DEFAULT_TERMINAL_FONT_SIZE.toLocaleString(localeTag()) })}</span>
                    <kbd class="right-dock-menu-shortcut">Ctrl+0</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-clear"
                    onSelect={() => {
                      pendingCloseFocus = "terminal"
                      clearTerminal()
                    }}
                  >
                    <Icon name="delete" size="compact" />
                    <span>{t("terminal.clear")}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="right-dock-menu-item"
                    data-ui="terminal-restart"
                    disabled={status() === "starting"}
                    onSelect={() => void replaceSession(selectedProfileID() || undefined)}
                  >
                    <Icon name="refresh" size="compact" />
                    <span>{t("terminal.restart")}</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-search-toggle"
              aria-pressed={searchOpen()}
              aria-expanded={searchOpen()}
              title={`${t("terminal.search")} (Ctrl/Cmd+F)`}
              aria-label={t("terminal.search")}
              onClick={toggleSearch}
            >
              <Icon name="search" size="compact" />
            </Button>
            <Show when={status() !== "exited"}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-send-to-chat"
                title={`${t(hasSelection() ? "terminal.send_selection_to_chat" : "terminal.send_output_to_chat")} (Ctrl+Shift+L)`}
                aria-label={t(hasSelection() ? "terminal.send_selection_to_chat" : "terminal.send_output_to_chat")}
                disabled={!outputOwner()}
                onClick={() => sendTerminalToChat("auto")}
              >
                <Icon name="quotation" size="compact" />
              </Button>
            </Show>
          </div>
        </header>
      </Portal>
    </Show>
  )
}
