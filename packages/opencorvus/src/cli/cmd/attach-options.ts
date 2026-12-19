import type { Argv, InferredOptionTypes } from "yargs"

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
