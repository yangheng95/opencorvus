import { EOL } from "node:os"

export const logo = {
  left: ["                   ", "█▀▀█ █▀▀█ █▀▀█ █▀▀▄", "█__█ █__█ █^^^ █__█", "▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀~~▀"],
  right: [
    "                             ",
    "█▀▀▀ █▀▀█ █▀▀▄ █__█ █__█ █▀▀▀",
    "█___ █__█ █___ ▀▄▄▀ █__█ ▀▀▀█",
    "▀▀▀▀ ▀▀▀▀ ▀___ _▀▀_ ▀▀▀▀ ▀▀▀▀",
  ],
}
export const marks = "_^~"

export function renderLogo(pad?: string) {
  if (
    Boolean(process.env.NO_COLOR) ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY ||
    process.stdout.columns < 55
  )
    return (pad ?? "") + "OpenCorvus"

  const result: string[] = []
  const reset = "\x1b[0m"
  const left = {
    fg: "\x1b[90m",
    shadow: "\x1b[38;5;235m",
    bg: "\x1b[48;5;235m",
  }
  const right = {
    fg: reset,
    shadow: "\x1b[38;5;238m",
    bg: "\x1b[48;5;238m",
  }
  const gap = " "
  const draw = (line: string, fg: string, shadow: string, bg: string) => {
    const parts: string[] = []
    for (const char of line) {
      if (char === "_") {
        parts.push(bg, " ", reset)
        continue
      }
      if (char === "^") {
        parts.push(fg, bg, "▀", reset)
        continue
      }
      if (char === "~") {
        parts.push(shadow, "▀", reset)
        continue
      }
      if (char === " ") {
        parts.push(" ")
        continue
      }
      parts.push(fg, char, reset)
    }
    return parts.join("")
  }
  logo.left.forEach((row, index) => {
    if (pad) result.push(pad)
    result.push(draw(row, left.fg, left.shadow, left.bg))
    result.push(gap)
    const other = logo.right[index] ?? ""
    result.push(draw(other, right.fg, right.shadow, right.bg))
    result.push(EOL)
  })
  return result.join("").trimEnd()
}
