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
