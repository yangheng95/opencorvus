import fuzzysort from "fuzzysort"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"

export type Choice = { value: string; label?: string; hint?: string; disabled?: boolean }
export function rank(choices: Choice[], query: string, limit = 8) {
  if (!query) return choices.slice(0, limit)
  return fuzzysort.go(query, choices, { keys: ["value", "label"], limit }).map((result) => result.obj)
}

export function token(before: string) {
  const match = /(?:^\/[^\s/]*|(?<!\S)@[^\s#"]*)$/u.exec(before)
  if (!match) return
  return { start: match.index, kind: match[0][0], query: match[0].slice(1) }
}

export async function complete(
  sdk: OpenCorvusClient,
  current: NonNullable<ReturnType<typeof token>>,
  catalog: Choice[],
  signal: AbortSignal,
) {
  if (current.kind === "/") return rank(catalog, current.query, catalog.length)
  const paths = await runRequest(
    "find.files",
    sdk.find.files({ query: current.query, type: "file", limit: 100 }, { signal }),
  )
  return rank(
    paths.map((value) => ({ value: value.replaceAll("\\", "/") })),
    current.query.replaceAll("\\", "/"),
  )
}

export async function commands(sdk: OpenCorvusClient, local: Choice[]) {
  const server = await runRequest("command.list", sdk.command.list({ catalog: "true" }))
  return [
    ...local,
    ...server
      .filter((c) => !local.some((l) => l.value === c.name))
      .map((c) => ({ value: c.name, hint: c.description })),
  ]
}
