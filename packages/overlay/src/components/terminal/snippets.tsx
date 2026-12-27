import { createSignal, For, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { guardNativeFormEnter, isPlainEscapeKey, shouldStopDropdownFormKeyDown } from "../../utils/keyboard"
import { addTerminalSnippet, readTerminalSnippets, removeTerminalSnippet } from "../../utils/terminal-snippets"
import { Button } from "../ui/Button"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Feedback } from "../ui/Feedback"
import { Icon } from "../ui/Icon"
import { TextField } from "../ui/TextField"

export function TerminalSnippets(props: { onRun: (command: string) => void }) {
  let sectionRef: HTMLElement | undefined
  let commandInputRef: HTMLInputElement | undefined
  let saveButtonRef: HTMLButtonElement | undefined
  const [snippets, setSnippets] = createSignal(readTerminalSnippets())
  const [label, setLabel] = createSignal("")
  const [command, setCommand] = createSignal("")
  const [failed, setFailed] = createSignal(false)

  function focusSnippetItemOrCommand(snippetID?: string) {
    queueMicrotask(() => {
      if (snippetID && sectionRef) {
        const items = sectionRef.querySelectorAll<HTMLElement>('[data-ui="terminal-snippet-item"]')
        for (const item of items) {
          if (item.dataset.snippetId === snippetID && item.isConnected) {
            item.focus()
            return
          }
        }
      }
      if (commandInputRef?.isConnected && !commandInputRef.disabled) {
        commandInputRef.focus()
      }
    })
  }

  function update(id?: string) {
    const active = document.activeElement
    const saveHeldFocus = !id && Boolean(saveButtonRef && active instanceof Node && saveButtonRef.contains(active))
    const previous = snippets()
    const deletedIndex = id ? previous.findIndex((item) => item.id === id) : -1
    const deleteHeldFocus = Boolean(
      id &&
      active instanceof HTMLElement &&
      active.closest<HTMLElement>(".terminal-panel__snippet")?.dataset.snippetId === id,
    )
    try {
      const next = id ? removeTerminalSnippet(id) : addTerminalSnippet({ label: label(), command: command() })
      setSnippets(next)
      if (!id) {
        setLabel("")
        setCommand("")
      }
      setFailed(false)
      if (saveHeldFocus) {
        focusSnippetItemOrCommand(next[0]?.id)
      } else if (deleteHeldFocus) {
        const surviving = next[deletedIndex] ?? next[deletedIndex - 1]
        focusSnippetItemOrCommand(surviving?.id)
      }
    } catch {
      setFailed(true)
    }
  }

  return (
    <section ref={(element) => { sectionRef = element }} data-ui="terminal-snippets-section">
      <div class="right-dock-menu-heading">{t("terminal.saved_snippets")}</div>
      <form
        class="terminal-panel__snippet-form"
        data-ui="terminal-snippet-form"
        onKeyDown={(event) => {
          if (guardNativeFormEnter(event)) {
            event.stopPropagation()
            return
          }
          if (isPlainEscapeKey(event) && (label() || command())) {
            event.preventDefault()
            event.stopPropagation()
            setLabel("")
            setCommand("")
            setFailed(false)
            return
          }
          if (shouldStopDropdownFormKeyDown(event)) event.stopPropagation()
        }}
        onSubmit={(event) => {
          event.preventDefault()
          if (command().trim()) update()
        }}
      >
        <TextField.Root size="sm">
          <TextField.Input
            data-ui="terminal-snippet-label-input"
            autocomplete="off"
            aria-label={t("terminal.snippet_label")}
            placeholder={t("terminal.snippet_label")}
            value={label()}
            onInput={(event) => setLabel(event.currentTarget.value)}
          />
        </TextField.Root>
        <TextField.Root size="sm">
          <TextField.Input
            ref={(element) => { commandInputRef = element }}
            data-ui="terminal-snippet-command-input"
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            aria-label={t("terminal.snippet_command")}
            placeholder={t("terminal.snippet_command")}
            value={command()}
            onInput={(event) => setCommand(event.currentTarget.value)}
          />
        </TextField.Root>
        <Button
          ref={(element: HTMLButtonElement) => { saveButtonRef = element }}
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
          <div class="terminal-panel__snippet" data-snippet-id={snippet.id}>
            <DropdownMenu.Item
              as="button"
              type="button"
              class="right-dock-menu-item terminal-panel__script-item"
              data-ui="terminal-snippet-item"
              data-snippet-id={snippet.id}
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
