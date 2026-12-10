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

  const state = createInstanceState(
    async () => {
      const enabled = new Map<string, Map<string, boolean>>()
      const cfg = await Config.get()

      const formatters = new Map<string, Formatter.Info>()
      if (cfg.formatter === false) {
        log.info("all formatters are disabled")
        return {
          enabled,
          formatters,
        }
      }

      for (const item of objectValues(Formatter as Record<string, Formatter.Info>)) {
        formatters.set(item.name, item)
      }
      for (const [name, item] of entries(
        (cfg.formatter ?? {}) as Exclude<NonNullable<Config.Info["formatter"]>, false>,
      )) {
        if (item.disabled) {
          formatters.delete(name)
          continue
        }
        const result = mergeDeep(
          formatters.get(name) ?? {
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
        formatters.set(name, result)
      }

      return {
        enabled,
        formatters,
      }
    },
    undefined,
    "format",
  )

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
    const s = await state()
    let statuses = s.enabled.get(item.name)
    if (!statuses) {
      statuses = new Map<string, boolean>()
      s.enabled.set(item.name, statuses)
    }
    const key = authorityKey(authority)
    let status = statuses.get(key)
    if (status === undefined) {
      status = await item.enabled(formatterTimeout(item.timeout), authority)
      setBoundedEnabled(statuses, key, status)
    } else {
      setBoundedEnabled(statuses, key, status)
    }
    return status
  }

  async function getFormatter(ext: string, authority: FormatterProcessAuthority) {
    const formatters = await state().then((x) => x.formatters)
    const normalizedExt = ext.toLowerCase()
    const result: Formatter.Info[] = []
    for (const item of formatters.values()) {
      log.info("checking", { name: item.name, ext: normalizedExt })
      if (!item.extensions.some((candidate) => candidate.toLowerCase() === normalizedExt)) continue
      if (!(await isEnabled(item, authority))) continue
      log.info("enabled", { name: item.name, ext: normalizedExt })
      result.push(item)
    }
    return result
  }

  export async function status() {
    const s = await state()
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

  export async function file(file: string, authority: FormatterProcessAuthority) {
    log.info("formatting", { file })
    const ext = path.extname(file)

    for (const item of await getFormatter(ext, authority)) {
      log.info("running", { command: item.command })
      try {
        const command = item.command.map((x) => x.replaceAll("$FILE", () => file))
        const options = {
          command,
          env: { ...process.env, ...item.environment },
          timeoutMs: formatterTimeout(item.timeout),
        }
        const result = await runFormatterProcess(authority, options)
        if (result.exitCode !== 0)
          log.error("failed", {
            command: item.command,
          })
      } catch (error) {
        log.error("failed to format file", {
          error,
          command: item.command,
          file,
        })
      }
    }
  }
}
