import { mentionSpans, type Composer } from "./composer"
import fuzzysort from "fuzzysort"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"

export type Choice = { value: string; label?: string; hint?: string; disabled?: boolean }
export function rank(choices: Choice[], query: string, limit = 8) {
  if (!query) return choices.slice(0, limit)
  return fuzzysort.go(query, choices, { keys: ["value", "label"], limit }).map((result) => result.obj)
}

export function token(text: string, cursor = text.length) {
  const slash = /^\/[^\s/\u0000]*/u.exec(text)
  if (slash && cursor > 0 && cursor <= slash[0].length)
    return { start: 0, end: slash[0].length, kind: "/" as const, query: text.slice(1, cursor), quoted: false }
  for (const { start, end, quoted, path } of mentionSpans(text)) {
    if (cursor > start && cursor <= end) {
      const length = Math.max(0, cursor - start - 1 - Number(quoted))
      return { start, end, kind: "@" as const, query: path.slice(0, length), quoted }
    }
  }
}

type Token = NonNullable<ReturnType<typeof token>>
export type Popup = Token & { items: Choice[]; index: number; navigated: boolean }
const immediate = new Set([
  "help",
  "status",
  "context",
  "cost",
  "clear",
  "new",
  "exit",
  "quit",
  "mcp",
  "skills",
  "diff",
  "rewind",
  "copy",
  "editor",
  "paste",
  "expand",
])

export function acceptCompletion(draft: Composer, popup: Popup, catalog: Choice[], key: "enter" | "tab") {
  const { start, end, kind, quoted, items, index, navigated } = popup
  const value = items[index]!.value
  const suffix = draft.text.slice(end)
  if (kind === "/") {
    const typed = draft.text.slice(1, end)
    if (key === "enter" && !navigated && catalog.some((c) => c.value === typed)) return "submit"
    const run = key === "enter" && immediate.has(value)
    const space = !run && !/^[\t\r\n]/.test(suffix)
    draft.replace(start, end + Number(space && suffix.startsWith(" ")), "/" + value + (space ? " " : ""))
    return run ? "submit" : "accept"
  }
  const directory = value.endsWith("/")
  const quote = quoted || /[\s"#]|[.,);:!?]$/u.test(value)
  const path = quote ? '"' + value + '"' : value
  const space = !directory && (!suffix || suffix.startsWith(" "))
  draft.replace(start, end + Number(space && !!suffix), "@" + path + (space ? " " : ""))
  if (quote && directory) draft.edit({ name: "left" })
  return "accept"
}

export async function complete(sdk: OpenCorvusClient, current: Token, catalog: Choice[], signal: AbortSignal) {
  if (current.kind === "/") return rank(catalog, current.query, catalog.length)
  const query = current.query.replaceAll("\\", "/")
  const search = (type?: "file") => runRequest("find.files", sdk.find.files({ query, limit: 100, type }, { signal }))
  // With an empty query the server's untyped search only returns directories.
  if (!query) {
    const [dirs, files] = await Promise.all([search(), search("file")])
    const paths: string[] = []
    for (let i = 0; i < Math.max(dirs.length, files.length) && paths.length < 8; i++) {
      if (dirs[i]) paths.push(dirs[i]!)
      if (files[i]) paths.push(files[i]!)
    }
    return paths.slice(0, 8).map((value) => ({ value: value.replaceAll("\\", "/") }))
  }
  const choices = (await search()).map((value) => ({ value: value.replaceAll("\\", "/") }))
  return rank(
    choices.filter((c) => c.value !== query || !query.endsWith("/")),
    query,
  )
}

export async function commands(sdk: OpenCorvusClient, local: Choice[], signal?: AbortSignal) {
  const server = await runRequest("command.list", sdk.command.list({ catalog: "true" }, { signal }))
  return [
    ...local,
    ...server
      .filter((c) => !local.some((l) => l.value === c.name))
      .map((c) => ({ value: c.name, hint: c.description })),
  ]
}
