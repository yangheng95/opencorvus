import { commands } from "../command-info"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import type { UsageStats } from "../../usage"
import type { readSessionStats } from "../../usage/session-stats"

export const StatsCommand = cmd({
  ...commands.stats,
  builder: (yargs: Argv) => {
    return yargs
      .option("days", {
        describe: "show stats for the last N days (default: all time)",
        type: "number",
      })
      .option("tools", {
        describe: "number of tools to show (default: all)",
        type: "number",
      })
      .option("models", {
        describe: "show model statistics (default: hidden). Pass a number to show top N, otherwise shows all",
      })
      .option("project", {
        describe: "filter by project (default: all projects, empty string: current project)",
        type: "string",
      })
  },
  handler: async (args) => {
    const { bootstrap } = await import("../bootstrap")
    const { Instance } = await import("../../project/instance")
    const { readSessionStats } = await import("../../usage/session-stats")
    await bootstrap(process.cwd(), async () => {
      const stats = readSessionStats({
        days: args.days,
        projectID: args.project === "" ? Instance.project.id : args.project,
      })

      let modelLimit: number | undefined
      if (args.models === true) {
        modelLimit = Infinity
      } else if (typeof args.models === "number") {
        modelLimit = args.models
      }

      displayStats(stats, args.tools, modelLimit)
    })
  },
})

function formatCost(summary: UsageStats.Summary, decimals: number, days = 1): string {
  const coverage = summary.billing.percent
  if (!summary.calls || !days || coverage === null) return "n/a"
  if (coverage === 0) return summary.billing.unknownTokens ? "unknown" : "unpriced"
  const suffix = coverage < 100 ? " (partial)" : ""
  return `$${(summary.costUSD / days).toFixed(decimals)}${suffix}`
}

function displayStats(stats: ReturnType<typeof readSessionStats>, toolLimit?: number, modelLimit?: number) {
  const width = 56

  function renderRow(label: string, value: string): string {
    const availableWidth = width - 1
    const paddingNeeded = availableWidth - label.length - value.length
    const padding = Math.max(0, paddingNeeded)
    return `│${label}${" ".repeat(padding)}${value} │`
  }

  function printTokens(tokens: UsageStats.TokenTotals, indent = "") {
    console.log(renderRow(indent + "Total Tokens", formatNumber(tokens.total)))
    console.log(renderRow(indent + "Input", formatNumber(tokens.input)))
    console.log(renderRow(indent + "Output", formatNumber(tokens.output)))
    console.log(renderRow(indent + "Reasoning", formatNumber(tokens.reasoning)))
    console.log(renderRow(indent + "Cache Read", formatNumber(tokens.cacheRead)))
    console.log(renderRow(indent + "Cache Write", formatNumber(tokens.cacheWrite)))
    console.log(renderRow(indent + "Cache Hit %", formatHitRatio(tokens)))
  }

  // Overview section
  console.log("┌────────────────────────────────────────────────────────┐")
  console.log("│                       OVERVIEW                         │")
  console.log("├────────────────────────────────────────────────────────┤")
  console.log(renderRow("Sessions", stats.totalSessions.toLocaleString()))
  console.log(renderRow("Messages", stats.totalMessages.toLocaleString()))
  console.log(renderRow("Provider calls", stats.summary.calls.toLocaleString()))
  console.log(renderRow("Days", stats.days.toString()))
  console.log("└────────────────────────────────────────────────────────┘")
  console.log()

  // Cost & Tokens section
  console.log("┌────────────────────────────────────────────────────────┐")
  console.log("│                    COST & TOKENS                       │")
  console.log("├────────────────────────────────────────────────────────┤")
  console.log(renderRow("Total Cost", formatCost(stats.summary, 2)))
  console.log(renderRow("Avg Cost/Day", formatCost(stats.summary, 2, stats.days)))
  console.log(renderRow("Avg Tokens/Session", formatNumber(Math.round(stats.tokensPerSession))))
  console.log(renderRow("Median Tokens/Session", formatNumber(Math.round(stats.medianTokensPerSession))))
  printTokens(stats.summary.tokens)
  console.log("└────────────────────────────────────────────────────────┘")
  console.log()

  // Model Usage section
  if (modelLimit !== undefined && stats.models.length > 0) {
    const sortedModels = stats.models.toSorted((a, b) => b.summary.calls - a.summary.calls)
    const modelsToDisplay = modelLimit === Infinity ? sortedModels : sortedModels.slice(0, modelLimit)

    console.log("┌────────────────────────────────────────────────────────┐")
    console.log("│                      MODEL USAGE                       │")
    console.log("├────────────────────────────────────────────────────────┤")
    for (const [index, { providerID, modelID, summary }] of modelsToDisplay.entries()) {
      if (index > 0) console.log("├────────────────────────────────────────────────────────┤")
      const model = `${providerID}/${modelID}`
      console.log(`│ ${model.padEnd(54)} │`)
      console.log(renderRow("  Provider calls", summary.calls.toLocaleString()))
      printTokens(summary.tokens, "  ")
      console.log(renderRow("  Cost", formatCost(summary, 4)))
    }
    console.log("└────────────────────────────────────────────────────────┘")
  }
  console.log()

  // Tool Usage section
  if (stats.tools.length > 0) {
    const sortedTools = stats.tools.toSorted((a, b) => b.count - a.count)
    const toolsToDisplay = toolLimit ? sortedTools.slice(0, toolLimit) : sortedTools

    console.log("┌────────────────────────────────────────────────────────┐")
    console.log("│                      TOOL USAGE                        │")
    console.log("├────────────────────────────────────────────────────────┤")

    const maxCount = sortedTools[0].count
    const totalToolUsage = stats.tools.reduce((sum, item) => sum + item.count, 0)

    for (const { tool, count } of toolsToDisplay) {
      const barLength = Math.max(1, Math.floor((count / maxCount) * 20))
      const bar = "█".repeat(barLength)
      const percentage = ((count / totalToolUsage) * 100).toFixed(1)

      const maxToolLength = 18
      const truncatedTool = tool.length > maxToolLength ? tool.substring(0, maxToolLength - 2) + ".." : tool
      const toolName = truncatedTool.padEnd(maxToolLength)

      const content = ` ${toolName} ${bar.padEnd(20)} ${count.toString().padStart(3)} (${percentage.padStart(4)}%)`
      const padding = Math.max(0, width - content.length - 1)
      console.log(`│${content}${" ".repeat(padding)} │`)
    }
    console.log("└────────────────────────────────────────────────────────┘")
  }
  console.log()
}

function formatHitRatio(t: UsageStats.TokenTotals): string {
  const billable = t.input + t.cacheRead + t.cacheWrite
  if (billable === 0) return "n/a"
  const ratio = t.cacheRead / billable
  return `${(ratio * 100).toFixed(1)}%  (${formatNumber(t.cacheRead)} / ${formatNumber(billable)})`
}

function formatNumber(num: number): string {
  if (num >= 1000000) {
    return (num / 1000000).toFixed(1) + "M"
  } else if (num >= 1000) {
    return (num / 1000).toFixed(1) + "K"
  }
  return num.toString()
}
