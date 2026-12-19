import { Log } from "../util/log"
import path from "path"
import z from "zod"

import * as Formatter from "./formatter"
import { Config } from "../config/config"
import { mergeDeep } from "remeda"
import { Instance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { entries, values as objectValues } from "@/util/object"
import { formatterTimeout, runFormatterProcess, type FormatterProcessAuthority } from "./process"

export namespace Format {
  const log = Log.create({ service: "format" })

  export const Status = z
    .object({
      name: z.string(),
      extensions: z.string().array(),
      enabled: z.boolean(),
    })
    .meta({
      ref: "FormatterStatus",
    })
  export type Status = z.infer<typeof Status>

  const MAX_ENABLED_CACHE_ENTRIES = 128

  type FormatInstanceState = {
    config: Config.Info | undefined
    enabled: Map<string, Map<string, boolean>>
    inFlight: Map<string, Promise<boolean>>
    formatters: Map<string, Formatter.Info>
    byExtension: Map<string, Formatter.Info[]>
    autoFormatOnToolWrite: boolean
  }

  function rebuildState(target: FormatInstanceState, cfg: Config.Info): void {
    target.config = cfg
    target.enabled.clear()
    target.inFlight.clear()
    target.formatters.clear()
    target.byExtension.clear()

    const hasExplicitActiveFormatter =
      cfg.formatter !== false &&
      cfg.formatter !== undefined &&
      entries(cfg.formatter as Exclude<NonNullable<Config.Info["formatter"]>, false>).some(
        ([, item]) => item.disabled !== true,
      )
    target.autoFormatOnToolWrite =
      cfg.formatter === false
        ? false
        : cfg.auto_format_on_write !== undefined
          ? cfg.auto_format_on_write
          : hasExplicitActiveFormatter

    if (cfg.formatter === false) {
      log.info("all formatters are disabled")
      return
    }

    for (const item of objectValues(Formatter as Record<string, Formatter.Info>)) {
      target.formatters.set(item.name, item)
    }
    for (const [name, item] of entries(
      (cfg.formatter ?? {}) as Exclude<NonNullable<Config.Info["formatter"]>, false>,
    )) {
      if (item.disabled) {
        target.formatters.delete(name)
        continue
      }
      const result = mergeDeep(
        target.formatters.get(name) ?? {
          name,
          command: [],
          extensions: [],
          enabled: async () => true,
        },
        item,
      ) as Formatter.Info

      if (result.command.length === 0) continue

      result.enabled = async () => true
      result.name = name
      target.formatters.set(name, result)
    }

    for (const item of target.formatters.values()) {
      for (const ext of item.extensions) {
        const normalized = ext.toLowerCase()
        let bucket = target.byExtension.get(normalized)
        if (!bucket) {
          bucket = []
          target.byExtension.set(normalized, bucket)
        }
        bucket.push(item)
      }
    }
  }

  const state = createInstanceState(
    async (): Promise<FormatInstanceState> => {
      const current: FormatInstanceState = {
        config: undefined,
        enabled: new Map<string, Map<string, boolean>>(),
        inFlight: new Map<string, Promise<boolean>>(),
        formatters: new Map<string, Formatter.Info>(),
        byExtension: new Map<string, Formatter.Info[]>(),
        autoFormatOnToolWrite: false,
      }
      rebuildState(current, await Config.get())
      return current
    },
    async (current) => {
      current.config = undefined
      current.enabled.clear()
      current.inFlight.clear()
      current.formatters.clear()
      current.byExtension.clear()
    },
    "format",
  )

  async function currentState(): Promise<FormatInstanceState> {
    const s = await state()
    const cfg = await Config.get()
    if (s.config !== cfg) {
      rebuildState(s, cfg)
    }
    return s
  }

  function authorityKey(authority: FormatterProcessAuthority) {
    return authority.kind === "task" ? `task:${authority.taskID}:${authority.cwd}` : `host:${authority.cwd}`
  }

  function setBoundedEnabled(statuses: Map<string, boolean>, key: string, value: boolean) {
    if (statuses.has(key)) statuses.delete(key)
    statuses.set(key, value)
    while (statuses.size > MAX_ENABLED_CACHE_ENTRIES) {
      const oldest = statuses.keys().next().value
      if (oldest === undefined) break
      statuses.delete(oldest)
    }
  }

  async function isEnabled(item: Formatter.Info, authority: FormatterProcessAuthority) {
    const s = await currentState()
    let statuses = s.enabled.get(item.name)
    if (!statuses) {
      statuses = new Map<string, boolean>()
      s.enabled.set(item.name, statuses)
    }
    const key = authorityKey(authority)
    const cached = statuses.get(key)
    if (cached !== undefined) {
      setBoundedEnabled(statuses, key, cached)
      return cached
    }
    const flightKey = `${item.name}\0${key}`
    const pending = s.inFlight.get(flightKey)
    if (pending) return pending
    const probe = Promise.resolve()
      .then(() => item.enabled(formatterTimeout(item.timeout), authority))
      .then((status) => {
        setBoundedEnabled(statuses!, key, status)
        return status
      })
      .finally(() => {
        if (s.inFlight.get(flightKey) === probe) s.inFlight.delete(flightKey)
      })
    s.inFlight.set(flightKey, probe)
    return probe
  }

  async function getFormatter(ext: string, authority: FormatterProcessAuthority) {
    const normalizedExt = ext.toLowerCase()
    if (!normalizedExt) return []
    const candidates = (await currentState()).byExtension.get(normalizedExt)
    if (!candidates || candidates.length === 0) return []
    const result: Formatter.Info[] = []
    for (const item of candidates) {
      if (!(await isEnabled(item, authority))) continue
      log.info("enabled", { name: item.name, ext: normalizedExt })
      result.push(item)
    }
    return result
  }

  export async function status() {
    const s = await currentState()
    const authority = { kind: "host" as const, cwd: Instance.directory }
    const result: Status[] = []
    for (const formatter of s.formatters.values()) {
      const enabled = await isEnabled(formatter, authority)
      result.push({
        name: formatter.name,
        extensions: formatter.extensions,
        enabled,
      })
    }
    return result
  }

  export type FormatTrigger = "explicit" | "tool_write"

  /** false skips rereading. A failed formatter may also have changed the file. */
  export async function file(
    file: string,
    authority: FormatterProcessAuthority,
    options?: { trigger?: FormatTrigger },
  ): Promise<boolean | { warning: string }> {
    if (options?.trigger === "tool_write" && !(await currentState()).autoFormatOnToolWrite) {
      return false
    }
    const ext = path.extname(file)
    const formatters = await getFormatter(ext, authority)
    if (formatters.length === 0) return false
    const warnings: string[] = []
    log.info("formatting", { file })

    for (const item of formatters) {
      log.info("running", { command: item.command })
      try {
        const command = item.command.map((x) => x.replaceAll("$FILE", () => file))
        const options = {
          command,
          env: { ...process.env, ...item.environment },
          timeoutMs: formatterTimeout(item.timeout),
        }
        const result = await runFormatterProcess(authority, options)
        if (result.exitCode !== 0) {
          warnings.push(`Formatter ${item.name} exited with code ${result.exitCode} for ${file}.`)
          log.warn("formatter exited unsuccessfully", { file, name: item.name, code: result.exitCode })
        }
      } catch (error) {
        warnings.push(`Formatter ${item.name} failed for ${file}: ${error instanceof Error ? error.message : String(error)}`)
        log.error("failed to format file", {
          error,
          command: item.command,
          file,
        })
      }
    }
    return warnings.length ? { warning: warnings.join("\n") } : true
  }
}
