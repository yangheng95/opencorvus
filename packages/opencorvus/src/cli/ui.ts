import { local } from "./interactive/i18n"
import z from "zod"
import { EOL } from "os"
import { NamedError } from "@opencorvus-ai/util/error"
import { renderLogo } from "./logo"
import { capabilities, type ColorPolicy } from "./terminal/capabilities"
import { ansi, type Role } from "./terminal/theme"
import { stripAnsi } from "./terminal/width"
import { renderMarkdown } from "./terminal/markdown"

export namespace UI {
  export const CancelledError = NamedError.create("UICancelledError", z.void())

  function style(role?: Role, bold = false) {
    return ansi(capabilities(process.stderr), role, bold ? [1] : role ? [] : [0])
  }
  export const Style = {
    get TEXT_HIGHLIGHT() {
      return style("accent")
    },
    get TEXT_HIGHLIGHT_BOLD() {
      return style("accent", true)
    },
    get TEXT_DIM() {
      return style("muted")
    },
    get TEXT_DIM_BOLD() {
      return style("muted", true)
    },
    get TEXT_NORMAL() {
      return style()
    },
    get TEXT_NORMAL_BOLD() {
      return style(undefined, true)
    },
    get TEXT_WARNING() {
      return style("warn")
    },
    get TEXT_WARNING_BOLD() {
      return style("warn", true)
    },
    get TEXT_DANGER() {
      return style("error")
    },
    get TEXT_DANGER_BOLD() {
      return style("error", true)
    },
    get TEXT_SUCCESS() {
      return style("success")
    },
    get TEXT_SUCCESS_BOLD() {
      return style("success", true)
    },
    get TEXT_INFO() {
      return style("codeType")
    },
    get TEXT_INFO_BOLD() {
      return style("codeType", true)
    },
  }

  export function println(...message: string[]) {
    print(...message)
    process.stderr.write(EOL)
  }

  export function print(...message: string[]) {
    blank = false
    const value = message.join(" ")
    process.stderr.write(capabilities(process.stderr).color ? value : stripAnsi(value))
  }

  let blank = false
  export function empty() {
    if (blank) return
    println(Style.TEXT_NORMAL)
    blank = true
  }

  export const logo = renderLogo

  export async function input(prompt: string): Promise<string> {
    const readline = require("readline")
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    })

    return new Promise((resolve) => {
      rl.question(prompt, (answer: string) => {
        rl.close()
        resolve(answer.trim())
      })
    })
  }

  export function error(message: string) {
    if (message.startsWith("Error: ")) {
      message = message.slice("Error: ".length)
    }
    println(Style.TEXT_DANGER_BOLD + local("Error: ", "错误：") + Style.TEXT_NORMAL + message)
  }

  export function markdown(text: string, color: ColorPolicy = "auto"): string {
    return renderMarkdown(text, capabilities(process.stderr, color))
  }
}
