import { EOL } from "node:os"
import { local, language, number, percent } from "../interactive/i18n"
import { displayWidth, padCells, truncateCells } from "../terminal/width"
import { commands } from "../command-info"
import { resolveTextOrJsonOutputFormat } from "../run-error"
import type { Argv } from "yargs"
import { coerceOptionalSingleChoice } from "./attach-options"
import { cmd } from "./cmd"
import { CliInputError } from "../error"
import type { UsageStats } from "../../usage"
import type { readSessionStats } from "../../usage/session-stats"

function parseNonNegativeIntOption(raw: unknown, flag: string): number | undefined {
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    throw new RangeError(local(`${flag} may only be specified once.`, `${flag} 只能指定一次。`))
  }
  if (typeof raw === "number") {
    if (Number.isInteger(raw) && raw >= 0) return raw
    throw new RangeError(local(`${flag} must be a non-negative integer.`, `${flag} 必须是非负整数。`))
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed)
      if (Number.isSafeInteger(parsed)) return parsed
    }
    throw new RangeError(local(`${flag} must be a non-negative integer.`, `${flag} 必须是非负整数。`))
  }
  throw new RangeError(local(`${flag} must be a non-negative integer.`, `${flag} 必须是非负整数。`))
}

function parseModelsOption(raw: unknown): number | undefined {
  if (raw === undefined || raw === false) return undefined
  if (Array.isArray(raw)) {
    throw new RangeError(local("--models may only be specified once.", "--models 只能指定一次。"))
  }
  if (raw === true || raw === "") return Infinity
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (trimmed === "false") return undefined
    if (trimmed === "true" || trimmed === "") return Infinity
  }
  return parseNonNegativeIntOption(raw, "--models")
}

export const StatsCommand = cmd({
  ...commands.stats,
  builder: (yargs: Argv) => {
    return yargs
      .option("days", {
        describe: local(
          "show stats for the last N rolling days (0 = current local calendar day; default: all time)",
          "最近 N 天滚动统计（0 表示本地当日；默认全部）",
        ),
        type: "string",
        coerce: (raw: unknown) => parseNonNegativeIntOption(raw, "--days"),
      })
      .option("tools", {
        describe: local("number of tools to show (default: all)", "展示的工具数量（默认全部）"),
        type: "string",
        coerce: (raw: unknown) => parseNonNegativeIntOption(raw, "--tools"),
      })
      .option("models", {
        describe: local(
          "show model statistics (default: hidden). Pass a non-negative integer to show top N, otherwise shows all",
          "显示模型统计，可指定非负整数数量（默认隐藏）",
        ),
        type: "string",
        coerce: parseModelsOption,
      })
      .option("project", {
        describe: local(
          'filter by registered project ID or directory path (default: all projects; "" = current project)',
          '按已注册项目 ID 或目录路径筛选（默认全部；"" 表示当前项目）',
        ),
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => {
          if (raw === undefined) return undefined
          if (Array.isArray(raw)) {
            throw new TypeError(local("--project may only be specified once", "--project 只能指定一次"))
          }
          if (typeof raw !== "string") {
            throw new TypeError(local("--project must be a string", "--project 必须是字符串"))
          }
          return raw
        },
      })
      .option("format", {
        describe: local("output format (text or json)", "输出格式（text 或 json）"),
        type: "string",
        choices: ["text", "json"] as const,
        requiresArg: true,
        coerce: coerceOptionalSingleChoice(["text", "json"] as const, "--format"),
      })
      .option("json", {
        describe: local("output usage statistics as JSON", "以 JSON 格式输出用量统计"),
        type: "boolean",
      })
  },
  handler: async (args) => {
    const outputFormat = resolveTextOrJsonOutputFormat({ format: args.format, json: args.json })
    const asJson = outputFormat === "json"
    const days = args.days
    const toolLimit = args.tools
    const modelLimit = args.models
    const { readSessionStats } = await import("../../usage/session-stats")
    const emit = (stats: ReturnType<typeof readSessionStats>, projectID?: string) => {
      if (asJson) {
        process.stdout.write(
          JSON.stringify(
            {
              days: stats.days,
              ...(projectID ? { projectID } : {}),
              totalSessions: stats.totalSessions,
              totalMessages: stats.totalMessages,
              tokensPerSession: stats.tokensPerSession,
              medianTokensPerSession: stats.medianTokensPerSession,
              summary: stats.summary,
              models: rankedModelUsage(stats.models, modelLimit === undefined ? Infinity : modelLimit),
              tools: rankedToolUsage(stats.tools, toolLimit),
            },
            null,
            2,
          ) + EOL,
        )
        return
      }
      displayStats(stats, toolLimit, modelLimit)
    }
    if (args.project === "") {
      const { bootstrap } = await import("../bootstrap")
      const { Instance } = await import("../../project/instance")
      await bootstrap(
        process.cwd(),
        async () => {
          const stats = readSessionStats({
            days,
            projectID: Instance.project.id,
          })

          emit(stats, Instance.project.id)
        },
        "identity",
        { persistRegistration: false },
      )
      return
    }
    const { Global } = await import("../../global")
    await Global.bootstrap()
    const projectID = args.project !== undefined ? await resolveRegisteredStatsProjectID(args.project) : undefined
    const stats = readSessionStats({
      days,
      projectID,
    })

    emit(stats, projectID)
  },
})

export async function resolveRegisteredStatsProjectID(selector: string): Promise<string> {
  const { Project } = await import("../../project/project")
  const { Filesystem } = await import("../../util/filesystem")
  const { resolveCanonicalPathSync } = await import("../../sandbox")
  const { Global } = await import("../../global")
  const path = await import("node:path")

  const registered = Project.list()
  const exactID = registered.find((project) => project.id === selector)
  if (exactID) return exactID.id

  const canonicalKey = (value: string) => {
    const expanded = Filesystem.expandHomePrefix(value, Global.Path.home)
    try {
      return Filesystem.normalizeForCompare(resolveCanonicalPathSync(expanded))
    } catch {
      return Filesystem.normalizeForCompare(path.resolve(expanded))
    }
  }

  const trimmed = selector.trim()
  if (trimmed) {
    const targetKey = canonicalKey(trimmed)
    const byPath = registered.find((project) => {
      const candidates = [project.worktree, ...(project.sandboxes ?? [])]
      return candidates.some((candidate) => Boolean(candidate) && canonicalKey(candidate) === targetKey)
    })
    if (byPath) return byPath.id
  }

  throw new CliInputError({
    message: local(
      `Unknown project selector ${JSON.stringify(selector)}. Pass a registered project ID, a registered project directory path, or --project "" for the current project.`,
      `未知项目筛选条件 ${JSON.stringify(selector)}。请传入已注册项目 ID、已注册项目目录路径，或使用 --project "" 表示当前项目。`,
    ),
  })
}

function formatCost(summary: UsageStats.Summary, decimals: number, days = 1): string {
  const coverage = summary.billing.percent
  if (!summary.calls || !days || coverage === null) return local("n/a", "不适用")
  if (coverage === 0) return summary.billing.unknownTokens ? local("unknown", "未知") : local("unpriced", "未定价")
  const suffix = coverage < 100 ? local(" (partial)", "（部分计价）") : ""
  return `$${number(summary.costUSD / days, decimals)}${suffix}`
}

export function statsRow(label: string, value: string, width = 56) {
  const right = truncateCells(value, width - 2)
  const left = width - 1 - displayWidth(right)
  return "│" + padCells(truncateCells(label, left), left) + right + " │"
}

function heading(label: string) {
  const left = Math.floor((56 - displayWidth(label)) / 2)
  return "│" + padCells(" ".repeat(left) + label, 56) + "│"
}

export function rankedToolUsage(tools: ReturnType<typeof readSessionStats>["tools"], toolLimit?: number) {
  const sortedTools = tools.toSorted((a, b) => b.count - a.count)
  return toolLimit === undefined ? sortedTools : sortedTools.slice(0, toolLimit)
}

export function rankedModelUsage(models: ReturnType<typeof readSessionStats>["models"], modelLimit?: number) {
  if (modelLimit === undefined) return []
  const sortedModels = models.toSorted(
    (a, b) =>
      b.summary.calls +
      (b.summary.unmeasuredInterruptedAttempts ?? 0) -
      (a.summary.calls + (a.summary.unmeasuredInterruptedAttempts ?? 0)),
  )
  return modelLimit === Infinity ? sortedModels : sortedModels.slice(0, modelLimit)
}

function displayStats(stats: ReturnType<typeof readSessionStats>, toolLimit?: number, modelLimit?: number) {
  const width = 56

  const renderRow = statsRow
  function printTokens(tokens: UsageStats.TokenTotals, indent = "") {
    console.log(renderRow(indent + local("Total Tokens", "总词元"), formatNumber(tokens.total)))
    console.log(renderRow(indent + local("Input", "输入"), formatNumber(tokens.input)))
    console.log(renderRow(indent + local("Output", "输出"), formatNumber(tokens.output)))
    console.log(renderRow(indent + local("Reasoning", "推理"), formatNumber(tokens.reasoning)))
    console.log(renderRow(indent + local("Cache Read", "缓存读取"), formatNumber(tokens.cacheRead)))
    console.log(renderRow(indent + local("Cache Write", "缓存写入"), formatNumber(tokens.cacheWrite)))
    console.log(renderRow(indent + local("Cache Hit %", "缓存命中率"), formatHitRatio(tokens)))
  }

  // Overview section
  console.log("┌────────────────────────────────────────────────────────┐")
  console.log(heading(local("OVERVIEW", "概览")))
  console.log("├────────────────────────────────────────────────────────┤")
  console.log(renderRow(local("Sessions", "会话"), stats.totalSessions.toLocaleString(language())))
  console.log(renderRow(local("Messages", "消息"), stats.totalMessages.toLocaleString(language())))
  console.log(renderRow(local("Provider calls", "服务商调用"), stats.summary.calls.toLocaleString(language())))
  if ((stats.summary.unmeasuredInterruptedAttempts ?? 0) > 0) {
    console.log(
      renderRow(
        local("Unmeasured attempts", "未计量尝试"),
        stats.summary.unmeasuredInterruptedAttempts!.toLocaleString(language()),
      ),
    )
  }
  console.log(renderRow(local("Days", "天数"), stats.days.toString()))
  console.log("└────────────────────────────────────────────────────────┘")
  console.log()

  // Cost & Tokens section
  console.log("┌────────────────────────────────────────────────────────┐")
  console.log(heading(local("COST & TOKENS", "费用与词元")))
  console.log("├────────────────────────────────────────────────────────┤")
  console.log(renderRow(local("Total Cost", "总费用"), formatCost(stats.summary, 2)))
  console.log(renderRow(local("Avg Cost/Day", "日均费用"), formatCost(stats.summary, 2, stats.days)))
  console.log(
    renderRow(local("Avg Tokens/Session", "每会话平均词元"), formatNumber(Math.round(stats.tokensPerSession))),
  )
  console.log(
    renderRow(
      local("Median Tokens/Session", "每会话词元中位数"),
      formatNumber(Math.round(stats.medianTokensPerSession)),
    ),
  )
  printTokens(stats.summary.tokens)
  console.log("└────────────────────────────────────────────────────────┘")
  console.log()

  // Model Usage section
  const modelsToDisplay = rankedModelUsage(stats.models, modelLimit)
  if (modelsToDisplay.length > 0) {
    console.log("┌────────────────────────────────────────────────────────┐")
    console.log(heading(local("MODEL USAGE", "模型用量")))
    console.log("├────────────────────────────────────────────────────────┤")
    for (const [index, { providerID, modelID, summary }] of modelsToDisplay.entries()) {
      if (index > 0) console.log("├────────────────────────────────────────────────────────┤")
      const model = `${providerID}/${modelID}`
      console.log(`│ ${padCells(truncateCells(model, 54), 54)} │`)
      console.log(renderRow(local("  Provider calls", "  服务商调用"), summary.calls.toLocaleString(language())))
      if ((summary.unmeasuredInterruptedAttempts ?? 0) > 0) {
        console.log(
          renderRow(
            local("  Unmeasured attempts", "  未计量尝试"),
            summary.unmeasuredInterruptedAttempts!.toLocaleString(language()),
          ),
        )
      }
      printTokens(summary.tokens, "  ")
      console.log(renderRow(local("  Cost", "  费用"), formatCost(summary, 4)))
    }
    console.log("└────────────────────────────────────────────────────────┘")
    console.log()
  }

  // Tool Usage section
  const toolsToDisplay = rankedToolUsage(stats.tools, toolLimit)
  if (toolsToDisplay.length > 0) {

    console.log("┌────────────────────────────────────────────────────────┐")
    console.log(heading(local("TOOL USAGE", "工具用量")))
    console.log("├────────────────────────────────────────────────────────┤")

    const maxCount = toolsToDisplay[0].count
    const totalToolUsage = stats.tools.reduce((sum, item) => sum + item.count, 0)

    for (const { tool, count } of toolsToDisplay) {
      const barLength = Math.max(1, Math.floor((count / maxCount) * 20))
      const bar = "█".repeat(barLength)
      const percentage = percent((count * 100) / totalToolUsage, 1)

      const maxToolLength = 18
      const toolName = padCells(truncateCells(tool, maxToolLength), maxToolLength)
      const content = ` ${toolName} ${bar.padEnd(20)} ${number(count).padStart(3)} (${percentage.padStart(5)})`
      const padding = Math.max(0, width - displayWidth(content) - 1)
      console.log(`│${content}${" ".repeat(padding)} │`)
    }
    console.log("└────────────────────────────────────────────────────────┘")
  }
  console.log()
}

function formatHitRatio(t: UsageStats.TokenTotals): string {
  const billable = t.input + t.cacheRead + t.cacheWrite
  if (billable === 0) return local("n/a", "不适用")
  const ratio = t.cacheRead / billable
  return `${percent(ratio * 100, 1)}  (${formatNumber(t.cacheRead)} / ${formatNumber(billable)})`
}

function formatNumber(num: number): string {
  if (num >= 1000) return num.toLocaleString(language(), { notation: "compact", maximumFractionDigits: 1 })
  return number(num)
}
