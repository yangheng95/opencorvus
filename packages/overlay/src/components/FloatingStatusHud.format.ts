import type {
  ContextCategoryBreakdown,
  ContextCategoryKey,
  SessionContextComposition,
  SubagentContextStatus,
} from "../services/session-context"
import {
  formatCompactTokens as compactTokens,
  formatExactTokens,
  type ContextBarSegmentKey,
  type ContextCompositionBarSegment,
  type ContextLimitSource,
} from "../utils/floating-status-telemetry"
import { formatPercent, localeTag, t, tc } from "../utils/i18n"

export const formatCompactTokens = (value: number) => compactTokens(value, localeTag())

export function formatTokenCountCompact(value: number): string {
  return tc("floating_hud.token_count", Math.round(value), { tokens: formatCompactTokens(Math.round(value)) })
}

export function formatTokenCountExact(value: number, locale: string): string {
  return tc("floating_hud.token_count", Math.round(value), { tokens: formatExactTokens(Math.round(value), locale) })
}

export function formatCompactChars(chars: number): string {
  return formatCompactTokens(chars)
}

export function formatApproxTokens(tokens: number): string {
  if (tokens <= 0) return "0"
  return `~${formatCompactTokens(tokens)}`
}

export function formatSharePercent(pct: number, tokens: number): string {
  if (tokens <= 0) return formatPercent(0)
  if (pct > 0 && pct < 0.1) return "<" + formatPercent(0.1)
  return formatPercent(pct)
}

export function contextBarSegmentLabelKey(key: ContextBarSegmentKey): string {
  switch (key) {
    case "system":
      return "floating_hud.ctx.cat.system"
    case "user":
      return "floating_hud.ctx.cat.user"
    case "assistant":
      return "floating_hud.ctx.cat.assistant"
    case "compaction":
      return "floating_hud.ctx.cat.compaction"
    case "skill":
      return "floating_hud.ctx.cat.skill"
    case "tool":
      return "floating_hud.ctx.cat.tool"
    case "subagent":
      return "floating_hud.ctx.cat.subagent"
    case "unattributed_prefix":
      return "floating_hud.ctx.cat.unattributed_prefix"
    case "free":
      return "floating_hud.ctx.cat.free"
    case "used":
      return "floating_hud.ctx.cat.used"
  }
}

export function formatContextBarSegmentTitle(
  segment: ContextCompositionBarSegment,
  limitSource: ContextLimitSource,
): string {
  const label = t(contextBarSegmentLabelKey(segment.key))
  const tokens = formatApproxTokens(segment.tokens)
  if (segment.key === "free") {
    return t(
      limitSource === "runtime_budget"
        ? "floating_hud.ctx.segment_tooltip_free_budget"
        : "floating_hud.ctx.segment_tooltip_free",
      {
        label,
        tokens,
        windowPct: formatSharePercent(segment.windowPct, segment.tokens),
      },
    )
  }
  if (limitSource !== null) {
    return t(
      limitSource === "runtime_budget"
        ? "floating_hud.ctx.segment_tooltip_budget"
        : "floating_hud.ctx.segment_tooltip_window",
      {
        label,
        tokens,
        windowPct: formatSharePercent(segment.windowPct, segment.tokens),
        sharePct: formatSharePercent(segment.sharePct, segment.tokens),
      },
    )
  }
  return t("floating_hud.ctx.segment_tooltip_used", {
    label,
    tokens,
    sharePct: formatSharePercent(segment.sharePct, segment.tokens),
  })
}

export function subagentStatusLabel(status: SubagentContextStatus): string {
  switch (status) {
    case "running":
      return t("floating_hud.ctx.status.running")
    case "completed":
      return t("floating_hud.ctx.status.completed")
    case "error":
      return t("floating_hud.ctx.status.error")
    case "idle":
      return t("floating_hud.ctx.status.idle")
  }
}

export function isCategoryExpandable(
  key: ContextCategoryKey,
  comp: SessionContextComposition | null | undefined,
): boolean {
  if (!comp) return false
  switch (key) {
    case "system": {
      const prefTokens = comp.systemDetail.userPreferenceTokens ?? 0
      const nonZero =
        (comp.systemDetail.coreTokens > 0 ? 1 : 0) +
        (prefTokens > 0 ? 1 : 0) +
        (comp.systemDetail.memoryTokens > 0 ? 1 : 0) +
        (comp.systemDetail.runtimeTokens > 0 ? 1 : 0)
      return nonZero > 1
    }
    case "user":
      return comp.userDetail.mediaParts > 0 && comp.userDetail.textTokens > 0
    case "assistant":
      return comp.assistantDetail.reasoningTokens > 0
    case "compaction":
      return false
    case "skill":
      return (
        comp.skillDetail.skills.length > 0 ||
        comp.skillDetail.catalogTokens + comp.skillDetail.schemaTokens > 0
      )
    case "tool":
      return comp.toolDetail.tools.length > 0 || comp.toolDetail.schemaTokens > 0
    case "subagent":
      return comp.subagentDetail.subagents.length > 0 || comp.subagentDetail.schemaTokens > 0
    case "unattributed_prefix":
      return false
  }
}

export function formatCategoryMeta(
  cat: ContextCategoryBreakdown,
  comp: SessionContextComposition | null | undefined,
  locale: string,
): string {
  if (!comp) return ""
  switch (cat.key) {
    case "system": {
      const hasPrefs = (comp.systemDetail.userPreferenceTokens ?? 0) > 0
      const hasMem = comp.systemDetail.memoryTokens > 0
      if (hasPrefs && hasMem) return t("floating_hud.ctx.meta.has_preferences_and_memory")
      if (hasPrefs) return t("floating_hud.ctx.meta.has_preferences")
      if (hasMem) return t("floating_hud.ctx.meta.has_memory")
      return ""
    }
    case "user": {
      const count = comp.userDetail.activeMessages
      if (count <= 0) return ""
      const base = tc("floating_hud.ctx.meta.user_msgs", count, {
        count: count.toLocaleString(locale),
      })
      if (comp.userDetail.mediaParts > 0) {
        const media = tc("floating_hud.ctx.meta.media_parts", comp.userDetail.mediaParts, {
          count: comp.userDetail.mediaParts.toLocaleString(locale),
        })
        return `${base} · ${media}`
      }
      return base
    }
    case "assistant": {
      const steps = comp.assistantDetail.activeSteps
      if (steps <= 0) return ""
      const base = tc("floating_hud.steps_count", steps, {
        count: steps.toLocaleString(locale),
      })
      return comp.assistantDetail.reasoningTokens > 0
        ? `${base} · ${t("floating_hud.ctx.meta.has_reasoning")}`
        : base
    }
    case "compaction":
      return cat.itemCount > 0
        ? tc("floating_hud.ctx.meta.compactions", cat.itemCount, {
            count: cat.itemCount.toLocaleString(locale),
          })
        : ""
    case "skill": {
      const { loadedSkillsCount, mountedSkills } = comp.skillDetail
      if (loadedSkillsCount > 0) {
        return t("floating_hud.ctx.meta.skills_loaded_of", {
          loaded: loadedSkillsCount.toLocaleString(locale),
          mounted: Math.max(loadedSkillsCount, mountedSkills).toLocaleString(locale),
        })
      }
      if (mountedSkills > 0) {
        return t("floating_hud.ctx.meta.skills_mounted", {
          count: mountedSkills.toLocaleString(locale),
        })
      }
      return ""
    }
    case "tool": {
      const { exposedTools, activeToolCalls } = comp.toolDetail
      const parts: string[] = []
      if (exposedTools > 0) {
        parts.push(
          tc("floating_hud.ctx.meta.tool_defs", exposedTools, {
            count: exposedTools.toLocaleString(locale),
          }),
        )
      }
      if (activeToolCalls > 0) {
        parts.push(
          tc("floating_hud.ctx.meta.tool_calls", activeToolCalls, {
            count: activeToolCalls.toLocaleString(locale),
          }),
        )
      }
      return parts.join(" · ")
    }
    case "subagent": {
      const { totalSubagents, runningSubagents } = comp.subagentDetail
      if (totalSubagents <= 0) return ""
      const base = tc("floating_hud.ctx.meta.subagents_count", totalSubagents, {
        count: totalSubagents.toLocaleString(locale),
      })
      if (runningSubagents > 0) {
        const running = tc("floating_hud.meta.agents_running", runningSubagents, {
          count: runningSubagents.toLocaleString(locale),
        })
        return `${base} · ${running}`
      }
      return base
    }
    case "unattributed_prefix":
      return ""
  }
}
