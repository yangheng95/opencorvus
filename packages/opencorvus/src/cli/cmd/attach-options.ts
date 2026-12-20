import { local } from "../interactive/i18n"
import type { Argv, InferredOptionTypes } from "yargs"

/** Accept an HTTP(S) base URL or the operator shorthand host:port. */
export function serverAddress(value: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError(
      local("--attach requires one non-empty value (alias --url)", "--attach 需要一个非空值（别名 --url）"),
    )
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
    throw new TypeError(
      local("--attach / --url requires a valid HTTP(S) server address", "--attach / --url 需要有效的 HTTP(S) 服务地址"),
    )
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
    describe: local(
      "base URL of a running opencorvus server (default: OPENCORVUS_URL or the configured local address)",
      "运行中服务的地址（默认 OPENCORVUS_URL 或配置的本地地址）",
    ),
  },
  dir: {
    type: "string" as const,
    describe: local(
      "project directory on the server for project-scoped routes (default: current directory)",
      "服务端项目目录（默认当前目录）",
    ),
  },
  format: {
    type: "string" as const,
    choices: ["table", "json"] as const,
    default: "table" as const,
    describe: local("output format", "输出格式"),
  },
} satisfies Record<string, unknown>

export type AttachOptions = InferredOptionTypes<typeof options>

export function withAttachOptions<T>(yargs: Argv<T>) {
  return yargs.options(options).middleware(async (args) => {
    if (args.url || process.env.OPENCORVUS_URL?.trim()) return
    const { configuredListener } = await import("../network")
    Object.assign(args, { url: await configuredListener() })
  })
}
