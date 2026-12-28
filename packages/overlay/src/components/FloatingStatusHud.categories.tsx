import { For, Show, type JSX } from "solid-js"
import { openConfigDialog } from "../services/config-dialog-control"
import type { ContextCategoryKey, SessionContextComposition } from "../services/session-context"
import {
  formatExactTokens,
  type DisambiguatedSubagentContextRow,
  type FloatingTelemetrySnapshot,
} from "../utils/floating-status-telemetry"
import { formatNumber, formatPercent, t, tc } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { formatCompactTokens, formatApproxTokens, subagentStatusLabel } from "./FloatingStatusHud.format"

export function createCategoryRenderer(options: {
  locale: () => string
  closePill: () => void
  snapshot: () => FloatingTelemetrySnapshot
}) {
  const { locale, closePill, snapshot } = options

  function renderSubagentRow(sa: DisambiguatedSubagentContextRow): JSX.Element {
    const loc = locale()
    const handoffText =
      sa.parentContextTokens > 0
        ? t("floating_hud.ctx.sub.subagent_handoff", { tokens: formatCompactTokens(sa.parentContextTokens) })
        : t("floating_hud.ctx.sub.subagent_handoff_zero")
    const ownText = t("floating_hud.ctx.sub.subagent_own_ctx", {
      tokens: formatCompactTokens(sa.ownContextTokens),
    })
    const stepsText = tc("floating_hud.steps_count", sa.steps, {
      count: sa.steps.toLocaleString(loc),
    })
    const hitText =
      sa.cacheHitRatePct !== null && sa.totalPromptTokens > 0
        ? t("floating_hud.ctx.sub.subagent_cache_hit", { percent: formatPercent(Math.round(sa.cacheHitRatePct)) })
        : ""
    const tooltip = t("floating_hud.ctx.sub.subagent_tooltip", {
      label: sa.roleBadge ? `${sa.displayLabel} (${sa.roleBadge})` : sa.displayLabel,
      status: subagentStatusLabel(sa.status),
      handoff: formatExactTokens(sa.parentContextTokens, loc),
      own: formatExactTokens(sa.ownContextTokens, loc),
      total: formatExactTokens(sa.totalTokens, loc),
    })

    return (
      <div class="oc-ctx-subagent" data-ui="floating-status-hud-subagent-row" title={tooltip}>
        <div class="oc-ctx-subagent__top">
          <span class="oc-ctx-subagent__identity">
            <span class="oc-ctx-subagent__dot" data-status={sa.status} aria-hidden="true" />
            <span class="oc-ctx-subagent__name">{sa.displayLabel}</span>
            <Show when={sa.roleBadge}>
              {(badge) => <span class="oc-ctx-subagent__badge">{badge()}</span>}
            </Show>
          </span>
          <span class="oc-ctx-subagent__handoff">{handoffText}</span>
        </div>
        <div class="oc-ctx-subagent__meta">
          <span>{ownText}</span>
          <span class="oc-ctx-subagent__dot-sep" aria-hidden="true">
            ·
          </span>
          <span>{stepsText}</span>
          <Show when={hitText}>
            <span class="oc-ctx-subagent__dot-sep" aria-hidden="true">
              ·
            </span>
            <span>{hitText}</span>
          </Show>
        </div>
      </div>
    )
  }

  function renderCategoryBreakdown(key: ContextCategoryKey, comp: SessionContextComposition): JSX.Element {
    const loc = locale()
    switch (key) {
      case "system":
        return (
          <div class="oc-ctx-sublist" data-ui="floating-status-hud-system-breakdown">
            <Show when={comp.systemDetail.coreTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.system_core")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.systemDetail.coreTokens)}</span>
              </div>
            </Show>
            <Show when={(comp.systemDetail.userPreferenceTokens ?? 0) > 0}>
              <button
                type="button"
                class="oc-ctx-subrow oc-ctx-subrow--action"
                data-ui="floating-status-hud-open-preferences"
                aria-label={t("floating_hud.ctx.sub.system_preferences_open")}
                onClick={() => {
                  closePill()
                  void openConfigDialog("personal-preferences").catch(() => {})
                }}
              >
                <span class="oc-ctx-subrow__label">
                  <span>{t("floating_hud.ctx.sub.system_preferences")}</span>
                  <Icon name="open-external" size="compact" />
                </span>
                <span class="oc-ctx-subrow__val">
                  {formatApproxTokens(comp.systemDetail.userPreferenceTokens ?? 0)}
                </span>
              </button>
            </Show>
            <Show when={comp.systemDetail.memoryTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.system_memory")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.systemDetail.memoryTokens)}</span>
              </div>
            </Show>
            <Show when={comp.systemDetail.runtimeTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.system_runtime")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.systemDetail.runtimeTokens)}</span>
              </div>
            </Show>
          </div>
        )
      case "user":
        return (
          <div class="oc-ctx-sublist">
            <div class="oc-ctx-subrow">
              <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.user_text")}</span>
              <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.userDetail.textTokens)}</span>
            </div>
            <Show when={comp.userDetail.mediaParts > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">
                  {t("floating_hud.ctx.sub.user_media", {
                    count: comp.userDetail.mediaParts.toLocaleString(loc),
                  })}
                </span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.userDetail.mediaTokens)}</span>
              </div>
            </Show>
          </div>
        )
      case "assistant":
        return (
          <div class="oc-ctx-sublist">
            <div class="oc-ctx-subrow">
              <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.assistant_text")}</span>
              <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.assistantDetail.textTokens)}</span>
            </div>
            <Show when={comp.assistantDetail.reasoningTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.assistant_reasoning")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.assistantDetail.reasoningTokens)}</span>
              </div>
            </Show>
          </div>
        )
      case "compaction":
        return null
      case "skill": {
        const catalogAndSchema = comp.skillDetail.catalogTokens + comp.skillDetail.schemaTokens
        return (
          <div class="oc-ctx-sublist" data-ui="floating-status-hud-skill-breakdown">
            <Show when={catalogAndSchema > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">
                  {t("floating_hud.ctx.sub.skill_catalog", {
                    count: comp.skillDetail.mountedSkills.toLocaleString(loc),
                  })}
                </span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(catalogAndSchema)}</span>
              </div>
            </Show>
            <For each={comp.skillDetail.skills}>
              {(sk) => (
                <div class="oc-ctx-subrow">
                  <span class="oc-ctx-subrow__label">
                    <span class="oc-ctx-subrow__code">{sk.name}</span>
                    <span class="oc-ctx-subrow__meta">
                      {`${formatNumber(sk.calls)}×`}
                      <Show when={sk.filesLoaded > 0}>
                        {` · ${tc("floating_hud.ctx.sub.skill_files", sk.filesLoaded, {
                          count: sk.filesLoaded.toLocaleString(loc),
                        })}`}
                      </Show>
                    </span>
                  </span>
                  <span class="oc-ctx-subrow__val">{formatApproxTokens(sk.tokens)}</span>
                </div>
              )}
            </For>
          </div>
        )
      }
      case "tool":
        return (
          <div class="oc-ctx-sublist" data-ui="floating-status-hud-tool-breakdown">
            <Show when={comp.toolDetail.schemaTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">
                  {t("floating_hud.ctx.sub.tool_schemas", {
                    count: comp.toolDetail.exposedTools.toLocaleString(loc),
                  })}
                </span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.toolDetail.schemaTokens)}</span>
              </div>
            </Show>
            <For each={comp.toolDetail.tools}>
              {(tool) => (
                <div class="oc-ctx-subrow">
                  <span class="oc-ctx-subrow__label">
                    <span class="oc-ctx-subrow__code">{tool.tool}</span>
                    <span class="oc-ctx-subrow__meta">
                      {`${formatNumber(tool.calls)}×`}
                      <Show when={tool.errors > 0}>
                        {` · ${t("floating_hud.ctx.sub.tool_errors", {
                          count: tool.errors.toLocaleString(loc),
                        })}`}
                      </Show>
                    </span>
                  </span>
                  <span class="oc-ctx-subrow__val">{formatApproxTokens(tool.tokens)}</span>
                </div>
              )}
            </For>
          </div>
        )
      case "subagent":
        return (
          <div class="oc-ctx-sublist oc-ctx-sublist--agents" data-ui="floating-status-hud-subagent-breakdown">
            <Show when={comp.subagentDetail.schemaTokens > 0}>
              <div class="oc-ctx-subrow">
                <span class="oc-ctx-subrow__label">{t("floating_hud.ctx.sub.subagent_schemas")}</span>
                <span class="oc-ctx-subrow__val">{formatApproxTokens(comp.subagentDetail.schemaTokens)}</span>
              </div>
            </Show>
            <For each={snapshot().context.subagents}>{(sa) => renderSubagentRow(sa)}</For>
          </div>
        )
      case "unattributed_prefix":
        return null
    }
  }

  return renderCategoryBreakdown
}
