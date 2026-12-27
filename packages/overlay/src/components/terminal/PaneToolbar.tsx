import { type Terminal } from "@xterm/xterm"
import { isFormSubmitShortcut, isPlainEscapeKey } from "../../utils/keyboard"
import { Key } from "@solid-primitives/keyed"
import { For, Show } from "solid-js"
import { Portal } from "solid-js/web"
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
  sharedTerminalFontSize, type TerminalPaneProps,
} from "./model"
import { type createTerminalPaneController } from "./controller"
import { TerminalSnippets } from "./snippets"

const PROMPT_START_PATTERN = /^(?:PS\s+[^\r\n>]{1,260}>|[A-Za-z]:\\[^\r\n>]{0,260}>)/

function lineFillsRowWidth(
  line: { translateToString: (trimRight?: boolean) => string } | undefined,
  cols: number,
): boolean {
  if (!line || cols <= 1) return false
  return line.translateToString(true).length >= cols - 1
}

function clearTerminalPreservingActivePrompt(terminal: Terminal | undefined) {
  if (!terminal) return
  const buf = terminal.buffer.active
  if (buf.type === "alternate") {
    terminal.clear()
    return
  }
  const absCursorY = buf.baseY + buf.cursorY
  const cols = terminal.cols
  const minStartY = Math.max(0, absCursorY - Math.max(1, terminal.rows - 1))
  let startY = absCursorY
  while (startY > minStartY) {
    const currentLine = buf.getLine(startY)
    const prevLine = buf.getLine(startY - 1)
    if (!currentLine || !prevLine) break
    if (!currentLine.isWrapped && PROMPT_START_PATTERN.test(currentLine.translateToString(true))) break
    if (currentLine.isWrapped || lineFillsRowWidth(prevLine, cols)) {
      startY -= 1
      continue
    }
    break
  }
  let endY = absCursorY
  while (endY + 1 < buf.length) {
    const curLine = buf.getLine(endY)
    const nextLine = buf.getLine(endY + 1)
    if (!curLine || !nextLine) break
    const nextTrimmed = nextLine.translateToString(true)
    if (nextTrimmed.length > 0 && (nextLine.isWrapped || lineFillsRowWidth(curLine, cols))) {
      endY += 1
      continue
    }
    break
  }
  if (startY === absCursorY && endY === absCursorY) {
    terminal.clear()
    return
  }
  const preservedRows: string[] = []
  for (let y = startY; y <= endY; y++) {
    preservedRows.push(buf.getLine(y)?.translateToString(y === endY) ?? "")
  }
  const relRow = absCursorY - startY
  const cursorCol = buf.cursorX
  terminal.clear()
  const redraw = preservedRows.map((row, idx) => `\x1b[${idx + 1};1H${row}`).join("")
  terminal.write(`\x1b[2J${redraw}\x1b[${relRow + 1};${cursorCol + 1}H`)
}

export function PaneToolbar(input: {
  pane: TerminalPaneProps
  controller: ReturnType<typeof createTerminalPaneController>
}) {
  const props = input.pane
  const {
    blocks, historyOpen, setHistoryOpen, profiles, selectedProfileID, customTitle, setCustomTitle,
    renaming, renameDraft, setRenameDraft, status, searchOpen, hasSelection, setScrolledUp,
    adjustTerminalFontSize, resetTerminalFontSize, runCommandInTerminal, copiedSelection, currentDirectory,
    shortDirectory, activeProfile, resolvedTitle, openRename, finishRename, sendTerminalToChat,
    outputOwner, copyTerminalSelection, startSession, toggleSearch, statusLabel, bindings,
  } = input.controller

  let pendingCloseFocus: "rename" | "terminal" | null = null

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
                      if (props.focused) bindings.restoreTerminalFocus()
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
                      clearTerminalPreservingActivePrompt(bindings.terminal)
                      setScrolledUp(false)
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
                    onSelect={() => void startSession(selectedProfileID() || undefined, { kind: "create" })}
                  >
                    <Icon name="refresh" size="compact" />
                    <span>{t("terminal.restart")}</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>
      </Portal>
    </Show>
  )
}
