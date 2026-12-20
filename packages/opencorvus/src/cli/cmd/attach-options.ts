import type { Argv, InferredOptionTypes } from "yargs"

/** Accept an HTTP(S) base URL or the operator shorthand host:port. */
export function serverAddress(value: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError("--attach requires one non-empty value (alias --url)")
  const candidate = value.trim()
  const hasScheme = /^https?:\/\//i.test(candidate)
  const authority = candidate.replace(/^https?:\/\//i, "").split("/")[0]!
  const address = hasScheme ? candidate : "http://" + candidate
  const url = URL.parse(address)
  if (
    !authority ||
    (!hasScheme && !/:\d+$/.test(authority)) ||
    authority.includes("@") ||
    authority.endsWith(":") ||
    !url ||
    !url.hostname ||
    url.port === "0" ||
    /[\s\\?#]/.test(candidate)
  )
    throw new TypeError("--attach / --url requires a valid HTTP(S) server address")
  return address.replace(/\/+$/, "")
}

/**
 * Shared options for command-line surfaces that drive an ALREADY RUNNING
 * `opencorvus serve` process over HTTP.
 *
 * These commands deliberately do not bootstrap an in-process runtime: the
 * durable interaction state they operate on (pending questions, pending
 * permission requests, Mission sessions) lives inside the serving process, and
 * opening a second writer against the same database would contend with it.
 */
const options = {
  url: {
    coerce: serverAddress,
    type: "string" as const,
    describe: "base URL of a running opencorvus server (default: OPENCORVUS_URL or the configured local address)",
  },
  dir: {
    type: "string" as const,
    describe: "project directory on the server for project-scoped routes (default: current directory)",
  },
  format: {
    type: "string" as const,
    choices: ["table", "json"] as const,
    default: "table" as const,
    describe: "output format",
  },
} satisfies Record<string, unknown>

export type AttachOptions = InferredOptionTypes<typeof options>

export function withAttachOptions<T>(yargs: Argv<T>) {
  return yargs.options(options)
}
