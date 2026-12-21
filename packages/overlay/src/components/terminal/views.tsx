import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Key } from "@solid-primitives/keyed"
import { createSignal, For, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { dismissDetectedPort } from "../../services/detected-ports"
import { formatErrorDetails } from "../../services/diagnostics"
import { terminalTabState, terminalProfileIconName, type TerminalProfileInfo } from "../../services/pty"
import { formatTerminalCommandBlockForChat, sendContextToChat } from "../../services/right-dock-chat-bridge"
import { localeTag, t } from "../../utils/i18n"
import { addTerminalSnippet, readTerminalSnippets, removeTerminalSnippet } from "../../utils/terminal-snippets"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Feedback } from "../ui/Feedback"
import { Icon } from "../ui/Icon"
import { Popover } from "../ui/Popover"
import { SearchField } from "../ui/SearchField"
import { SelectControl } from "../ui/SelectControl"
import { TextField } from "../ui/TextField"
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  TERMINAL_QUICK_COMMANDS,
  sharedTerminalFontSize,
  type TerminalPanelProps,
  type TerminalPaneProps,
} from "./model"
import { createTerminalPanelController, createTerminalPaneController } from "./controller"

import "@xterm/xterm/css/xterm.css"
export function TerminalPanel(props: TerminalPanelProps) {
  const {
    split,
    focused,
    setFocused,
    ratio,
    wide,
    directory,
    ports,
    copyStatus,
    copyPort,
    toggleSplit,
    resize,
    observePanes,
    project,
    bindings,
  } = createTerminalPanelController(props)

  const pane = (index: 0 | 1) => (
    <TerminalPane
      {...props}
      paneIndex={index}
      toolbar={bindings.toolbar}
      project={project()}
      split={split()}
      focused={focused() === index}
      onFocusPane={() => setFocused(index)}
      toggleSplit={toggleSplit}
    />
  )

  return (
    <section
      class="terminal-panel"
      data-ui="terminal-panel"
      data-split={String(split())}
      data-status={terminalTabState(props.tabID)?.status ?? "idle"}
      aria-label={t("right_dock.tool.terminal")}
      onKeyDown={(event) => {
        if (isImeKeyboardEvent(event)) return
        if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === "Digit5" && directory()) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) toggleSplit()
        }
      }}
    >
      <Show
        when={directory()}
        fallback={
          <div class="right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="terminal" size="medium" />
            </span>
            <strong>{t("right_dock.tool.terminal")}</strong>
            <p>{t("terminal.select_project")}</p>
          </div>
        }
      >
        <div ref={bindings.toolbar} />
        <Show when={ports().length}>
          <div class="terminal-panel__ports" data-ui="terminal-detected-ports">
            <For each={ports()}>
              {(entry) => (
                <div class="terminal-panel__port">
                  <button
                    type="button"
                    data-ui="terminal-port-open"
                    title={t("terminal.port_open", { url: entry.url })}
                    aria-label={t("terminal.port_open", { url: entry.url })}
                    onClick={() => props.onOpenUrl?.(entry.url)}
                  >
                    <span class="local-server-dot" aria-hidden="true" />
                    {entry.host}:{entry.port}
                  </button>
                  <button
                    type="button"
                    data-ui="terminal-port-copy"
                    title={t("browser_preview.web.copy_url")}
                    aria-label={t("browser_preview.web.copy_url")}
                    onClick={() => void copyPort(entry.url)}
                  >
                    <Show when={copyStatus()?.url === entry.url} fallback={<Icon name="copy" size="compact" />}>
                      <span role="status">
                        {t(copyStatus()?.failed ? "terminal.port_copy_failed" : "common.copied")}
                      </span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    data-ui="terminal-port-dismiss"
                    title={t("common.dismiss")}
                    aria-label={t("common.dismiss")}
                    onClick={() => dismissDetectedPort(entry.directory, entry.key)}
                  >
                    <Icon name="close" size="compact" />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <div
          ref={observePanes}
          class="terminal-panel__panes"
          data-wide={String(wide())}
          style={
            split()
              ? {
                  [wide() ? "grid-template-columns" : "grid-template-rows"]:
                    `minmax(0, ${ratio()}fr) auto minmax(0, ${100 - ratio()}fr)`,
                }
              : {}
          }
        >
          {pane(0)}
          <Show when={split()}>
            <div
              class="terminal-panel__divider"
              data-ui="terminal-split-resizer"
              role="separator"
              tabIndex={0}
              aria-label={t("terminal.resize_split")}
              aria-orientation={wide() ? "vertical" : "horizontal"}
              aria-valuemin={25}
              aria-valuemax={75}
              aria-valuenow={Math.round(ratio())}
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
                const rect = bindings.panes.getBoundingClientRect()
                resize(
                  100 * (wide() ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height),
                )
              }}
              onDblClick={() => resize(50)}
              onKeyDown={(event) => {
                const step = wide() ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
                if (!step.includes(event.key)) return
                event.preventDefault()
                resize(ratio() + (event.key === step[0] ? -5 : 5))
              }}
            />
            {pane(1)}
          </Show>
        </div>
      </Show>
    </section>
  )
}

function TerminalSnippets(props: { onRun: (command: string) => void }) {
  const [snippets, setSnippets] = createSignal(readTerminalSnippets())
  const [label, setLabel] = createSignal("")
  const [command, setCommand] = createSignal("")
  const [failed, setFailed] = createSignal(false)

  function update(id?: string) {
    try {
      setSnippets(id ? removeTerminalSnippet(id) : addTerminalSnippet({ label: label(), command: command() }))
      if (!id) {
        setLabel("")
        setCommand("")
      }
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  return (
    <section data-ui="terminal-snippets-section">
      <div class="right-dock-menu-heading">{t("terminal.saved_snippets")}</div>
      <form
        class="terminal-panel__snippet-form"
        data-ui="terminal-snippet-form"
        onKeyDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault()
          if (command().trim()) update()
        }}
      >
        <TextField.Root size="sm">
          <TextField.Input
            data-ui="terminal-snippet-label-input"
            aria-label={t("terminal.snippet_label")}
            placeholder={t("terminal.snippet_label")}
            value={label()}
            onInput={(event) => setLabel(event.currentTarget.value)}
          />
        </TextField.Root>
        <TextField.Root size="sm">
          <TextField.Input
            data-ui="terminal-snippet-command-input"
            aria-label={t("terminal.snippet_command")}
            placeholder={t("terminal.snippet_command")}
            value={command()}
            onInput={(event) => setCommand(event.currentTarget.value)}
          />
        </TextField.Root>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          tone="neutral"
          data-ui="terminal-snippet-save"
          disabled={!command().trim()}
        >
          {t("common.save")}
        </Button>
      </form>
      <Show when={failed()}>
        <Feedback tone="error">{t("terminal.snippet_failed")}</Feedback>
      </Show>
      <For each={snippets()}>
        {(snippet) => (
          <div class="terminal-panel__snippet">
            <DropdownMenu.Item
              as="button"
              type="button"
              class="right-dock-menu-item terminal-panel__script-item"
              data-ui="terminal-snippet-item"
              title={snippet.command}
              onSelect={() => props.onRun(snippet.command)}
            >
              <Icon name="run" size="compact" />
              <span class="terminal-panel__script-name">{snippet.label}</span>
              <Show when={snippet.command !== snippet.label}>
                <span class="terminal-panel__script-cmd">{snippet.command}</span>
              </Show>
            </DropdownMenu.Item>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="terminal-snippet-delete"
              title={t("common.delete")}
              aria-label={t("terminal.delete_snippet", { label: snippet.label })}
              onClick={() => update(snippet.id)}
            >
              <Icon name="delete" size="compact" />
            </Button>
          </div>
        )}
      </For>
    </section>
  )
}

function TerminalPane(props: TerminalPaneProps) {
  const {
    primary,
    blocks,
    historyOpen,
    setHistoryOpen,
    operationFailure,
    profiles,
    selectedProfileID,
    customTitle,
    setCustomTitle,
    renaming,
    renameDraft,
    setRenameDraft,
    status,
    exitCode,
    errorDetails,
    errorSummary,
    searchOpen,
    searchQuery,
    setSearchQuery,
    searchCaseSensitive,
    setSearchCaseSensitive,
    searchRegex,
    setSearchRegex,
    hasSelection,
    scrolledUp,
    setScrolledUp,
    adjustTerminalFontSize,
    resetTerminalFontSize,
    runCommandInTerminal,
    copiedSelection,
    currentDirectory,
    shortDirectory,
    activeProfile,
    resolvedTitle,
    searchStatusText,
    openRename,
    finishRename,
    sendTerminalToChat,
    outputOwner,
    copyTerminalSelection,
    startSession, retrySession, truncationNotice,
    runSearch,
    toggleSearch,
    statusLabel,
    bindings,
  } = createTerminalPaneController(props)

  return (
    <section
      class="terminal-panel__pane"
      data-ui="terminal-pane"
      data-pane-index={props.paneIndex}
      data-focused={String(props.focused)}
      onFocusIn={props.onFocusPane}
      onPointerDown={props.onFocusPane}
      data-status={status()}
      aria-label={resolvedTitle()}
      onKeyDown={(event) => {
        if (isImeKeyboardEvent(event)) return
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          event.stopPropagation()
          if (!searchOpen()) toggleSearch()
          else bindings.searchInputRef?.focus({ preventScroll: true })
        }
      }}
    >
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
                      value={renameDraft()}
                      aria-label={t("terminal.rename")}
                      onInput={(event) => setRenameDraft(event.currentTarget.value)}
                      onBlur={() => void finishRename("blur")}
                      onKeyDown={(event) => {
                        if (isImeKeyboardEvent(event)) return
                        if (event.key === "Enter") {
                          event.preventDefault()
                          void finishRename("submit")
                        } else if (event.key === "Escape") {
                          event.preventDefault()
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
                      setCustomTitle("")
                      void startSession(next.id, { kind: "create" })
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
                              disabled={status() === "starting" || /[\x00-\x1f\x7f]/.test(block().command)}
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
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone={copiedSelection() ? "accent" : "neutral"}
                data-ui="terminal-copy"
                data-mode={hasSelection() ? "selection" : "output"}
                title={t(
                  copiedSelection() ? "common.copied" : hasSelection() ? "common.copy" : "terminal.copy_recent_output",
                )}
                aria-label={t(
                  copiedSelection() ? "common.copied" : hasSelection() ? "common.copy" : "terminal.copy_recent_output",
                )}
                disabled={!outputOwner()}
                onClick={copyTerminalSelection}
              >
                <Icon name={copiedSelection() ? "check" : "copy"} size="compact" />
              </Button>
              <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="terminal-scripts-menu"
                  disabled={status() === "starting"}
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
                    <Show when={props.project?.scripts.length}>
                      <div class="right-dock-menu-heading">{t("terminal.package_scripts")}</div>
                      <For each={props.project?.scripts}>
                        {(item) => (
                          <DropdownMenu.Item
                            as="button"
                            type="button"
                            class="right-dock-menu-item terminal-panel__script-item"
                            data-ui="terminal-script-item"
                            aria-label={t("terminal.run_script") + " · " + item.name}
                            title={item.command}
                            onSelect={() => runCommandInTerminal(`${props.project.runner} run ${item.name}`)}
                          >
                            <Icon name="run" size="compact" />
                            <span class="terminal-panel__script-name">{item.name}</span>
                            <span class="terminal-panel__script-cmd">{item.command}</span>
                          </DropdownMenu.Item>
                        )}
                      </For>
                      <DropdownMenu.Separator />
                    </Show>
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
              <DropdownMenu.Root placement="bottom-end" gutter={4} fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="terminal-font-menu"
                  title={t("terminal.font_size", { size: sharedTerminalFontSize() })}
                  aria-label={t("terminal.font_size", { size: sharedTerminalFontSize() })}
                >
                  <Icon name="zoom-in" size="compact" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class="right-dock-menu" data-ui="terminal-font-controls">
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
                      <span>{t("terminal.font_reset", { size: DEFAULT_TERMINAL_FONT_SIZE })}</span>
                      <kbd class="right-dock-menu-shortcut">Ctrl+0</kbd>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-send-to-chat"
                title={`${t(hasSelection() ? "terminal.send_selection_to_chat" : "terminal.send_output_to_chat")} (Ctrl+Shift+L)`}
                aria-label={t(hasSelection() ? "terminal.send_selection_to_chat" : "terminal.send_output_to_chat")}
                disabled={!outputOwner()}
                onClick={sendTerminalToChat}
              >
                <Icon name="quotation" size="compact" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-rename"
                title={t("terminal.rename")}
                aria-label={t("terminal.rename")}
                onClick={openRename}
              >
                <Icon name="edit" size="compact" />
              </Button>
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
                data-ui="terminal-search-toggle"
                aria-pressed={searchOpen()}
                title={`${t("terminal.search")} (Ctrl/Cmd+F)`}
                aria-label={t("terminal.search")}
                onClick={toggleSearch}
              >
                <Icon name="search" size="compact" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-clear"
                title={t("terminal.clear")}
                aria-label={t("terminal.clear")}
                onClick={() => {
                  bindings.terminal?.clear()
                  setScrolledUp(false)
                  bindings.terminal?.focus()
                }}
              >
                <Icon name="delete" size="compact" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-ui="terminal-restart"
                title={t("terminal.restart")}
                aria-label={t("terminal.restart")}
                onClick={() => void startSession(selectedProfileID() || undefined, { kind: "create" })}
              >
                <Icon name="refresh" size="compact" />
              </Button>
            </div>
          </header>
        </Portal>
      </Show>

      <Show when={props.split}>
        <div class="terminal-panel__pane-header">
          <span class="terminal-panel__status-dot" data-status={status()} aria-hidden="true" />
          <span>{resolvedTitle()}</span>
          <Show when={!primary}>
            <button
              type="button"
              data-ui="terminal-split-close"
              aria-label={t("terminal.close_split")}
              title={t("terminal.close_split")}
              onClick={props.toggleSplit}
            >
              <Icon name="close" size="compact" />
            </button>
          </Show>
        </div>
      </Show>

      <Show when={searchOpen()}>
        <div class="terminal-panel__search-bar" data-ui="terminal-search-bar">
          <SearchField
            clearable
            size="sm"
            inputRef={(el) => {
              bindings.searchInputRef = el
            }}
            value={searchQuery()}
            placeholder={t("artifact.terminal.search")}
            onValueChange={(value) => {
              setSearchQuery(value)
              if (!value) bindings.searchAddon?.clearDecorations()
              else runSearch("next", true)
            }}
            onSubmit={() => runSearch("next")}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                toggleSearch()
                return
              }
              if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault()
                runSearch("previous")
              }
            }}
          />
          <Button
            type="button"
            variant={searchCaseSensitive() ? "outline" : "ghost"}
            size="sm"
            tone={searchCaseSensitive() ? "accent" : "neutral"}
            class="terminal-panel__search-flag"
            data-ui="terminal-search-case"
            aria-pressed={searchCaseSensitive()}
            title={t("workspace_search.case_sensitive")}
            aria-label={t("workspace_search.case_sensitive")}
            onClick={() => {
              setSearchCaseSensitive((value) => !value)
              if (searchQuery()) runSearch("next", false)
            }}
          >
            Aa
          </Button>
          <Button
            type="button"
            variant={searchRegex() ? "outline" : "ghost"}
            size="sm"
            tone={searchRegex() ? "accent" : "neutral"}
            class="terminal-panel__search-flag"
            data-ui="terminal-search-regex"
            aria-pressed={searchRegex()}
            title={t("workspace_search.use_regex")}
            aria-label={t("workspace_search.use_regex")}
            onClick={() => {
              setSearchRegex((value) => !value)
              if (searchQuery()) runSearch("next", false)
            }}
          >
            .*
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            disabled={!searchQuery()}
            title={t("artifact.terminal.previous_match")}
            aria-label={t("artifact.terminal.previous_match")}
            onClick={() => runSearch("previous")}
          >
            <Icon name="chevron-up" size="compact" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            disabled={!searchQuery()}
            title={t("artifact.terminal.next_match")}
            aria-label={t("artifact.terminal.next_match")}
            onClick={() => runSearch("next")}
          >
            <Icon name="chevron-down" size="compact" />
          </Button>
          <Show when={searchStatusText()}>
            {(text) => (
              <span class="terminal-panel__search-status" role="status" aria-live="polite">
                {text()}
              </span>
            )}
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            title={t("common.close")}
            aria-label={t("common.close")}
            onClick={toggleSearch}
          >
            <Icon name="close" size="compact" />
          </Button>
        </div>
      </Show>

      <Show when={operationFailure()}>
        {(failure) => (
          <Feedback tone="error" details={formatErrorDetails(failure().error)}>
            {t(`terminal.${failure().operation}_failed`)}
          </Feedback>
        )}
      </Show>
      <Show when={truncationNotice()}>
        <Feedback tone="warning">{truncationNotice()}</Feedback>
      </Show>
      <Show when={errorSummary()}>
        <div class="terminal-panel__feedback">
          <Feedback
            tone="error"
            details={errorDetails() || undefined}
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                disabled={status() === "starting"}
                onClick={() => status() === "missing"
                  ? void startSession(selectedProfileID() || undefined, { kind: "create" })
                  : void retrySession()}
              >
                {t(status() === "missing" ? "terminal.create" : status() === "disconnected" ? "terminal.reconnect" : "common.retry")}
              </Button>
            }
          >
            {errorSummary()}
          </Feedback>
        </div>
      </Show>

      <div class="terminal-panel__stage" onClick={() => bindings.terminal?.focus()}>
        <div
          class="terminal-panel__viewport"
          ref={(el) => {
            bindings.viewportHost = el
          }}
        />
        <Show when={scrolledUp()}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            tone="neutral"
            class="terminal-panel__scroll-bottom"
            data-ui="terminal-scroll-bottom"
            onClick={(event) => {
              event.stopPropagation()
              bindings.terminal?.scrollToBottom()
              setScrolledUp(false)
              bindings.terminal?.focus()
            }}
          >
            <Icon name="chevron-down" size="compact" />
            <span>{t("terminal.scroll_to_bottom")}</span>
          </Button>
        </Show>
      </div>

      <Show when={status() === "exited"}>
        <div
          class="terminal-panel__exit-banner"
          data-ui="terminal-exit-banner"
          data-tone={exitCode() === 0 || exitCode() === null ? "neutral" : "error"}
          role="status"
        >
          <span class="terminal-panel__exit-banner-text">{statusLabel()}</span>
          <div class="terminal-panel__exit-banner-actions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              data-ui="terminal-exit-send-chat"
              disabled={!outputOwner()}
              onClick={sendTerminalToChat}
            >
              <Icon name="quotation" size="compact" />
              <span>{t("terminal.send_output_to_chat")}</span>
            </Button>
            <Button
              type="button"
              variant="solid"
              size="sm"
              tone="accent"
              data-ui="terminal-exit-restart"
              onClick={() => void startSession(selectedProfileID() || undefined, { kind: "create" })}
            >
              <Icon name="refresh" size="compact" />
              <span>{t("terminal.restart")}</span>
            </Button>
          </div>
        </div>
      </Show>
    </section>
  )
}
