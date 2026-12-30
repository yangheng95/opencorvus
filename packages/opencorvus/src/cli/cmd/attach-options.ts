import { parseServerBaseUrl } from "@opencorvus-ai/transport-protocol"
import { HttpQueryLimit, HttpTaskListQuery } from "@/server/query-schema"
import { CliValidationTypeError } from "../error"
import { resolveTableOrJsonOutputFormat } from "../output-format"
import { local } from "../interactive/i18n"
import type { Argv, InferredOptionTypes } from "yargs"

/** Use the same limit schema as the command’s HTTP route. */
export function parseCliPageLimit(raw: unknown, flag = "--limit", scope: "project-task" | "ledger" = "ledger"): number {
  const project = scope === "project-task"
  const max = project ? 100 : 200
  const limit = (project ? HttpTaskListQuery.shape.limit.unwrap() : HttpQueryLimit).safeParse(raw)
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || !limit.success) {
    throw new CliValidationTypeError(local(`${flag} must be an integer from 1 to ${max}`, `${flag} 必须是 1 到 ${max} 之间的整数`))
  }
  return limit.data
}

/** Reject repeated or invalid values for a single-choice CLI option. */
export function coerceSingleChoice<const T extends readonly string[]>(
  allowed: T,
  flag: string,
): (raw: unknown) => T[number] {
  return (raw: unknown): T[number] => {
    if (Array.isArray(raw)) {
      throw new CliValidationTypeError(local(`${flag} may only be specified once`, `${flag} 只能指定一次`))
    }
    if (typeof raw !== "string" || !allowed.includes(raw)) {
      throw new CliValidationTypeError(
        local(
          `Invalid ${flag} value: must be one of ${allowed.join(", ")}`,
          `无效的 ${flag} 值：必须为 ${allowed.join("、")} 之一`,
        ),
      )
    }
    return raw as T[number]
  }
}

/** Reject repeated or invalid values for an optional single-choice CLI option. */
export function coerceOptionalSingleChoice<const T extends readonly string[]>(
  allowed: T,
  flag: string,
): (raw: unknown) => T[number] | undefined {
  const required = coerceSingleChoice(allowed, flag)
  return (raw: unknown): T[number] | undefined => {
    if (raw === undefined) return undefined
    return required(raw)
  }
}

/** Reject repeated or blank values for an optional singleton string CLI option. */
export function coerceSingleString(flag: string): (raw: unknown) => string | undefined {
  return (raw: unknown): string | undefined => {
    if (raw === undefined) return undefined
    if (Array.isArray(raw) || typeof raw !== "string" || !raw.trim()) {
      throw new CliValidationTypeError(local(`${flag} requires one non-empty value`, `${flag} 需要一个非空值`))
    }
    return raw
  }
}

/** Parse a required strict literal boolean ("true" or "false") without implicit coercion. */
export function parseCliBooleanLiteral(raw: unknown, flag: string): "true" | "false" {
  if (raw !== "true" && raw !== "false") {
    throw new CliValidationTypeError(local(`${flag} must be true or false`, `${flag} 必须为 true 或 false`))
  }
  return raw
}

/** Parse an optional singleton positive decimal integer option without yargs numeric increment coercion. */
export function parseCliPositiveInt(
  raw: unknown,
  flag: string,
  max = 2147483647,
): number | undefined {
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    throw new CliValidationTypeError(local(`${flag} may only be specified once`, `${flag} 只能指定一次`))
  }
  const text = typeof raw === "string" ? raw : typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : ""
  if (!/^\d+$/.test(text)) {
    throw new CliValidationTypeError(
      local(`${flag} requires a positive integer up to ${max}`, `${flag} 需要不超过 ${max} 的正整数`),
    )
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) {
    throw new CliValidationTypeError(
      local(`${flag} requires a positive integer up to ${max}`, `${flag} 需要不超过 ${max} 的正整数`),
    )
  }
  return value
}

/** Parse a required strict non-negative decimal integer cursor timestamp. */
export function parseCliCursorTimestamp(raw: unknown, flag = "--cursor-updated"): number {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new CliValidationTypeError(local(`${flag} must be a non-negative integer`, `${flag} 必须是非负整数`))
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) {
    throw new CliValidationTypeError(local(`${flag} must be a safe integer`, `${flag} 必须是安全整数`))
  }
  return value
}

/** Accept an HTTP(S) base URL or the operator shorthand host:port. */
export function serverAddress(value: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new CliValidationTypeError(
      local("--attach requires one non-empty value (alias --url)", "--attach 需要一个非空值（别名 --url）"),
    )
  const candidate = value.trim()
  const address = /^(?:\[[^\]]+\]|[^:/]+):\d+(?:\/|$)/.test(candidate) ? "http://" + candidate : candidate
  try {
    return parseServerBaseUrl(address).href
  } catch (cause) {
    throw new CliValidationTypeError(
      local("--attach / --url requires a valid HTTP(S) server address", "--attach / --url 需要有效的 HTTP(S) 服务地址"),
      { cause },
    )
  }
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
    alias: ["attach"],
    coerce: serverAddress,
    type: "string" as const,
    requiresArg: true,
    describe: local(
      "base URL of a running opencorvus server (default: OPENCORVUS_URL or the configured local address)",
      "运行中服务的地址（默认 OPENCORVUS_URL 或配置的本地地址）",
    ),
  },
  dir: {
    type: "string" as const,
    requiresArg: true,
    coerce: coerceSingleString("--dir"),
    describe: local(
      "project directory on the server for project-scoped routes (default: current directory)",
      "服务端项目目录（默认当前目录）",
    ),
  },
  format: {
    type: "string" as const,
    requiresArg: true,
    choices: ["table", "json"] as const,
    coerce: coerceOptionalSingleChoice(["table", "json"] as const, "--format"),
    describe: local("output format (table or json)", "输出格式（table 或 json）"),
  },
  json: {
    type: "boolean" as const,
    describe: local("output as JSON", "以 JSON 格式输出"),
  },
} satisfies Record<string, unknown>

export type AttachOptions = Omit<InferredOptionTypes<typeof options>, "format"> & {
  format: "table" | "json"
}

export function withAttachOptions<T>(yargs: Argv<T>, config?: { dirDescribe?: string }): Argv<T & AttachOptions> {
  const effective = config?.dirDescribe
    ? { ...options, dir: { ...options.dir, describe: config.dirDescribe } }
    : options
  return yargs.options(effective).middleware(async (args) => {
    Object.assign(args, {
      format: resolveTableOrJsonOutputFormat({
        format: typeof args.format === "string" ? args.format : undefined,
        json: typeof args.json === "boolean" ? args.json : undefined,
      }),
    })
    if (args.url || process.env.OPENCORVUS_URL?.trim()) return
    const { configuredListener } = await import("../network")
    Object.assign(args, { url: await configuredListener() })
  }) as unknown as Argv<T & AttachOptions>
}
