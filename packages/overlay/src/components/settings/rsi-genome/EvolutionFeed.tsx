import { createMemo, For, Show } from "solid-js"
import { formatErrorDetails } from "../../../services/diagnostics"
import { openConfigDialog } from "../../../services/config-dialog-control"
import {
  applyRsiSkillAction,
  rollbackRsiGenome,
  type RsiExpertSquadItem,
  type RsiFrictionCluster,
  type RsiGenerationItem,
  type RsiSkillItem,
} from "../../../services/rsi-genome"
import { formatTimestamp, reasonLabel } from "../rsi-control"
import { recommendedSkillAction, findConversationForGeneration } from "../rsi-presentation"
import { RsiInfoIcon } from "../RsiInfoIcon"
import { localeTag, t, tc } from "../../../utils/i18n"
import { Badge, type BadgeTone } from "../../ui/Badge"
import { Button } from "../../ui/Button"
import { Feedback } from "../../ui/Feedback"
import { type GenomeModel } from "./controller"
import {
  moduleLabel,
  shortSha,
  formatBytes,
  formatGenerationNotes,
  formatPercent,
  tierLabel,
  lifecycleTone,
  lifecycleLabel,
  originLabel,
  generationStatusTone,
  generationStatusLabel,
  frictionKindLabel,
  frictionSeverityLabel,
} from "./presentation"

export function EvolutionFeed(input: { model: GenomeModel }) {
  const {
    readyData,
    activePointer,
    busyAction,
    runAction,
    identity,
    conversations,
    historyError,
    inspectGenerationDiff,
    pointer,
    data,
    openConversation,
    approveStaged,
  } = input.model
  const previous = createMemo(() => {
    const owner = activePointer()
    if (!owner || owner.activeCommit === "factory") return
    const current = readyData()?.lineage.find((item) => item.id === owner.deployment.activationID)
    if (current) return current.priorID ?? "factory"
  })
  const hasCapabilities = () => data().skills.length > 0 || data().expertSquads.length > 0
  return (
    <>
      <Show when={data().frictionClusters.length > 0}>
        <section id="rsi-section-insights" class="rsi-subsection">
          <h3 class="rsi-section-title">{t("rsi.feed.insights")}</h3>
          <div class="rsi-genome-card-list" data-ui="rsi-friction-list">
            <For each={data().frictionClusters}>
              {(cluster: RsiFrictionCluster) => (
                <article class="rsi-clean-item">
                  <div class="rsi-genome-item-head">
                    <div class="rsi-genome-item-title">
                      <strong>{frictionKindLabel(cluster.kind)}</strong>
                      <Show when={cluster.severity === "high"}>
                        <Badge tone="bad" size="sm">
                          {frictionSeverityLabel(cluster.severity)}
                        </Badge>
                      </Show>
                    </div>
                    <div class="rsi-clean-item__meta">
                      <span class="rsi-genome-stat-meta">
                        {tc("rsi.insights.recent_count", cluster.occurrences, {
                          count: cluster.occurrences.toLocaleString(localeTag()),
                        })}
                      </span>
                      <RsiInfoIcon
                        label={t("rsi.info.friction_details")}
                        heading={frictionKindLabel(cluster.kind)}
                        entries={[
                          {
                            label: t("rsi.info.severity"),
                            value: frictionSeverityLabel(cluster.severity),
                          },
                          {
                            label: t("rsi.gateway.runs"),
                            value: tc("rsi.friction.occurrences", cluster.occurrences, {
                              count: cluster.occurrences.toLocaleString(localeTag()),
                            }),
                          },
                          {
                            label: t("rsi.gateway.projects"),
                            value: tc("rsi.friction.projects", cluster.projectCount, {
                              count: cluster.projectCount.toLocaleString(localeTag()),
                            }),
                          },
                          {
                            label: t("rsi.info.latest_seen"),
                            value: formatTimestamp(cluster.latestAt),
                          },
                          {
                            label: t("rsi.info.fingerprint"),
                            value: cluster.fingerprint,
                            mono: true,
                          },
                        ]}
                      />
                    </div>
                  </div>
                  <p class="rsi-genome-item-summary">
                    {cluster.summary && cluster.summary !== cluster.kind
                      ? cluster.summary
                      : t(`rsi.friction.summary.${cluster.kind}`)}
                  </p>
                </article>
              )}
            </For>
          </div>
        </section>
      </Show>
      <Show when={hasCapabilities()}>
        <section id="rsi-section-capabilities" class="rsi-subsection">
          <h3 class="rsi-section-title">{t("rsi.feed.capabilities")}</h3>
          <Show when={data().skills.length > 0}>
            <div class="rsi-genome-card-list" data-ui="rsi-skills-list">
              <For each={data().skills}>
                {(item: RsiSkillItem) => {
                  const action = recommendedSkillAction(item)
                  return (
                    <article class="rsi-clean-item" data-skill={item.skillName}>
                      <div class="rsi-genome-item-head">
                        <div class="rsi-genome-item-title">
                          <strong>{item.skillName}</strong>
                          <Badge tone={lifecycleTone(item.lifecycle)} size="sm">
                            {lifecycleLabel(item.lifecycle)}
                          </Badge>
                        </div>
                        <div class="rsi-clean-item__meta">
                          <RsiInfoIcon
                            label={t("rsi.info.skill_details")}
                            heading={item.skillName}
                            entries={[
                              {
                                label: t("rsi.info.scope"),
                                value:
                                  item.scope === "global" ? t("rsi.scope.global_short") : t("rsi.scope.project_short"),
                              },
                              {
                                label: t("rsi.skill.invocations"),
                                value: item.invocations.toLocaleString(localeTag()),
                              },
                              {
                                label: t("rsi.skill.win_rate"),
                                value: formatPercent(item.winRate),
                              },
                              {
                                label: t("rsi.info.review_status"),
                                value: t("rsi.skill.outcomes", {
                                  helped: item.helpedCount.toLocaleString(localeTag()),
                                  failed: item.failedCount.toLocaleString(localeTag()),
                                }),
                              },
                              {
                                label: t("rsi.info.pairs"),
                                value: tc("rsi.skill.paired", item.pairedSamples, {
                                  count: item.pairedSamples.toLocaleString(localeTag()),
                                  delta:
                                    item.contribution === null
                                      ? t("rsi.skill.unmeasured")
                                      : new Intl.NumberFormat(localeTag(), {
                                          style: "percent",
                                          signDisplay: "exceptZero",
                                          maximumFractionDigits: 1,
                                        }).format(item.contribution),
                                }),
                              },
                              {
                                label: t("rsi.info.bundle_id"),
                                value: item.bundleOID,
                                mono: true,
                              },
                            ]}
                          />
                        </div>
                      </div>

                      <Show when={item.description}>
                        <p class="rsi-genome-item-summary">{item.description}</p>
                      </Show>

                      <div class="rsi-genome-item-actions">
                        <Button
                          type="button"
                          size="sm"
                          variant={action === "archive" ? "ghost" : "outline"}
                          tone={action === "promote_global" ? "accent" : "neutral"}
                          aria-disabled={Boolean(busyAction()) || undefined}
                          aria-busy={busyAction() === `skill-${action}-${item.skillName}` || undefined}
                          onClick={() => {
                            if (busyAction()) return
                            void runAction(`skill-${action}-${item.skillName}`, () =>
                              applyRsiSkillAction({
                                ...(action === "promote_global"
                                  ? { ...identity("global"), source: identity("project").expected }
                                  : identity(item.scope)),
                                skillName: item.skillName,
                                action,
                              }),
                            )
                          }}
                        >
                          {item.lifecycle === "prune_candidate" ? t("rsi.skill.clean_up") : t(`rsi.skill.${action}`)}
                        </Button>
                      </div>
                    </article>
                  )
                }}
              </For>
            </div>
          </Show>
          <Show when={data().expertSquads.length > 0}>
            <div class="rsi-genome-card-list" data-ui="rsi-expert-squads-list">
              <For each={data().expertSquads}>
                {(squad: RsiExpertSquadItem) => (
                  <article class="rsi-clean-item" data-expert-squad={squad.id}>
                    <div class="rsi-genome-item-head">
                      <div class="rsi-genome-item-title">
                        <strong>{squad.name}</strong>
                        <span class="rsi-genome-stat-meta">
                          {tc("rsi.capabilities.members", squad.agentCount, {
                            count: squad.agentCount.toLocaleString(localeTag()),
                          })}
                          {" · "}
                          {tc("rsi.capabilities.workflows", squad.workflowCount, {
                            count: squad.workflowCount.toLocaleString(localeTag()),
                          })}
                        </span>
                      </div>
                      <div class="rsi-clean-item__meta">
                        <RsiInfoIcon
                          label={t("rsi.info.squad_details")}
                          heading={squad.name}
                          entries={[
                            {
                              label: t("rsi.info.identifier"),
                              value: `${squad.namespace}/${squad.id} · v${squad.version}`,
                              mono: true,
                            },
                            { label: t("rsi.info.tier"), value: tierLabel(squad.tier) },
                            {
                              label: t("rsi.info.scope"),
                              value:
                                squad.scope === "global" ? t("rsi.scope.global_short") : t("rsi.scope.project_short"),
                            },
                            ...(squad.productPillars.length > 0
                              ? [
                                  {
                                    label: t("rsi.info.pillars"),
                                    value: squad.productPillars
                                      .map((p) =>
                                        p === "code"
                                          ? t("rsi.expert_squad.pillar_code")
                                          : t("rsi.expert_squad.pillar_work"),
                                      )
                                      .join(" · "),
                                  },
                                ]
                              : []),
                            {
                              label: t("rsi.info.composition"),
                              value: t("rsi.expert_squad.metrics", {
                                agents: squad.agentCount.toLocaleString(localeTag()),
                                workflows: squad.workflowCount.toLocaleString(localeTag()),
                                capabilitySets: squad.capabilitySetCount.toLocaleString(localeTag()),
                                configFields: squad.configurationFieldCount.toLocaleString(localeTag()),
                                publishers: squad.artifactPublisherCount.toLocaleString(localeTag()),
                                skills: squad.skillCount.toLocaleString(localeTag()),
                                tools: squad.toolCount.toLocaleString(localeTag()),
                                mcp: squad.mcpCount.toLocaleString(localeTag()),
                              }),
                            },
                            { label: t("rsi.info.size"), value: formatBytes(squad.totalBytes) },
                            {
                              label: t("rsi.info.digest"),
                              value: squad.packageDigest,
                              mono: true,
                            },
                          ]}
                        />
                      </div>
                    </div>

                    <Show when={squad.description}>
                      <p class="rsi-genome-item-summary">{squad.description}</p>
                    </Show>

                    <Show when={squad.selectorSummary}>
                      <p class="rsi-genome-item-summary">{squad.selectorSummary}</p>
                    </Show>

                    <div class="rsi-genome-item-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        data-ui={`rsi-squad-open-catalog-${squad.id}`}
                        onClick={() => void openConfigDialog("expert-squad").catch(() => {})}
                      >
                        {t("rsi.expert_squad.open_catalog")}
                      </Button>
                    </div>
                  </article>
                )}
              </For>
            </div>
          </Show>
        </section>
      </Show>
      <Show when={data().recentGenerations.length || conversations().length || previous() || historyError()}>
        <section id="rsi-section-history" class="rsi-subsection">
          <div class="rsi-settings-head">
            <h3 class="rsi-section-title">{t("rsi.feed.history")}</h3>
            <Show when={previous()}>
              {(target) => (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  data-ui="rsi-rollback-previous"
                  aria-disabled={Boolean(busyAction()) || undefined}
                  aria-busy={busyAction() === "rollback-previous" || undefined}
                  onClick={() => {
                    if (busyAction()) return
                    void runAction("rollback-previous", () =>
                      rollbackRsiGenome({
                        ...identity(),
                        targetActivationID: target(),
                        reason: t("rsi.lineage.reason", { id: pointer().deployment.activationID }),
                      }),
                    )
                  }}
                >
                  {t("rsi.bubble.rollback_prev")}
                </Button>
              )}
            </Show>
          </div>
          <Show when={historyError()}>
            {(cause) => (
              <Feedback tone="warning" details={formatErrorDetails(cause())}>
                {t("rsi.chat.history_error")}
              </Feedback>
            )}
          </Show>
          <Show when={!data().recentGenerations.length && conversations()[0]}>
            {(latest) => (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                tone="neutral"
                onClick={() => openConversation(latest().correlationID)}
              >
                {t("rsi.chat.latest")}
              </Button>
            )}
          </Show>
          <div class="rsi-genome-card-list" data-ui="rsi-generations-list">
            <For each={data().recentGenerations}>
              {(gen: RsiGenerationItem) => {
                const related = () => findConversationForGeneration(gen, conversations())
                const statusBadge = () => {
                  if (gen.isActive) return { tone: "ok" as BadgeTone, text: t("rsi.generation.active") }
                  if (gen.isStaged) return { tone: "warn" as BadgeTone, text: t("rsi.staged.badge") }
                  return { tone: generationStatusTone(gen.status), text: generationStatusLabel(gen.status) }
                }
                return (
                  <article class="rsi-clean-item" data-commit={gen.commitSha}>
                    <div class="rsi-genome-item-head">
                      <div class="rsi-genome-item-title">
                        <strong>{gen.title}</strong>
                        <Badge tone={statusBadge().tone} size="sm">
                          {statusBadge().text}
                        </Badge>
                      </div>
                      <div class="rsi-clean-item__meta">
                        <span class="rsi-genome-stat-meta">{formatTimestamp(gen.timeCreated)}</span>
                        <RsiInfoIcon
                          label={t("rsi.info.version_details")}
                          heading={gen.title}
                          entries={[
                            { label: t("rsi.info.commit"), value: gen.commitSha, mono: true },
                            { label: t("rsi.info.activation_id"), value: gen.activationID ?? "", mono: true },
                            { label: t("rsi.info.origin"), value: originLabel(gen.origin) },
                            { label: t("rsi.info.tier"), value: tierLabel(gen.tier) },
                            ...(gen.modules.length > 0
                              ? [
                                  {
                                    label: t("rsi.info.modules"),
                                    value: gen.modules.map(moduleLabel).join(" · "),
                                  },
                                ]
                              : []),
                            { label: t("rsi.generation.dev_pass"), value: formatPercent(gen.passRate) },
                            {
                              label: t("rsi.generation.holdout_pass"),
                              value: formatPercent(gen.holdoutPassRate),
                            },
                            { label: t("rsi.info.size"), value: formatBytes(gen.genomeBytes) },
                            {
                              label: t("rsi.info.review_status"),
                              value:
                                gen.evaluationStatus === "unevaluated"
                                  ? t("rsi.generation.unevaluated")
                                  : t(`rsi.generation.critic_${gen.criticVerdict}`),
                            },
                          ]}
                        />
                      </div>
                    </div>

                    <Show when={gen.status === "experimental" && reasonLabel(related()?.reasonCode ?? "")}>
                      {(reason) => <p class="rsi-genome-item-summary">{reason()}</p>}
                    </Show>
                    <Show when={formatGenerationNotes(gen)}>
                      {(summary) => <p class="rsi-genome-item-summary">{summary()}</p>}
                    </Show>

                    <div class="rsi-genome-item-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        onClick={(event) => inspectGenerationDiff(gen.commitSha, undefined, event.currentTarget)}
                      >
                        {t("rsi.generation.view_diff")}
                      </Button>

                      <Show when={related()}>
                        {(conversation) => (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            tone="neutral"
                            onClick={() => openConversation(conversation().correlationID)}
                          >
                            {t("rsi.chat.view")}
                          </Button>
                        )}
                      </Show>
                      <Show
                        when={gen.isStaged && gen.commitSha === pointer().stagedCommit && pointer().stagedOperationID}
                      >
                        <Button
                          type="button"
                          size="sm"
                          variant="solid"
                          tone="accent"
                          aria-disabled={Boolean(busyAction()) || undefined}
                          aria-busy={busyAction() === "approve" || undefined}
                          onClick={() => {
                            if (!busyAction()) approveStaged(gen.commitSha)
                          }}
                        >
                          {t("rsi.staged.approve_promote")}
                        </Button>
                      </Show>

                      <Show when={!gen.isActive && gen.activationID}>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          tone="neutral"
                          aria-disabled={Boolean(busyAction()) || undefined}
                          aria-busy={busyAction() === `switch-${gen.commitSha}` || undefined}
                          data-ui={`rsi-rollback-commit-${gen.commitSha.slice(0, 8)}`}
                          onClick={() => {
                            if (busyAction()) return
                            void runAction(`switch-${gen.commitSha}`, () =>
                              rollbackRsiGenome({
                                ...identity(),
                                targetActivationID: gen.activationID!,
                                reason: t("rsi.generation.restore", { version: shortSha(gen.commitSha) }),
                              }),
                            )
                          }}
                        >
                          {t("rsi.generation.switch_to")}
                        </Button>
                      </Show>
                    </div>
                  </article>
                )
              }}
            </For>
          </div>
        </section>
      </Show>
      <Show
        when={
          !data().frictionClusters.length &&
          !hasCapabilities() &&
          !data().recentGenerations.length &&
          !conversations().length
        }
      >
        <ol class="rsi-simple-guide" data-ui="rsi-simple-guide">
          <li>{t("rsi.guide.work", { providers: t("cmdk.settings.providers") })}</li>
          <li>{t("rsi.guide.notice")}</li>
          <li>{t("rsi.guide.confirm")}</li>
        </ol>
      </Show>
    </>
  )
}
