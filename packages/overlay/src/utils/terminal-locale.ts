import { Terminal } from "@xterm/xterm"
import { t } from "./i18n"

export function localizeTerminal(terminal: Terminal | undefined, title?: string, paneLabel?: string) {
  const base = title === undefined ? t("terminal.input") : t("artifact.terminal.transcript", { title })
  const label = paneLabel ? `${base} — ${paneLabel}` : base
  Terminal.strings.tooMuchOutput = t("artifact.terminal.too_much_output")
  terminal?.textarea?.setAttribute("aria-label", label)
}
