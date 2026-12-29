import { createSignal, onCleanup } from "solid-js"
import { t } from "../../../utils/i18n"
import { formatErrorDetails, runPostCommitUiEffect } from "../../../services/diagnostics"
import type { SkillInventoryScope } from "../../../store/app"
import { nativeConfirm } from "../../../utils/native"
import {
  searchSkillMarket, inspectSkillMarket, installSkillMarket,
  type SkillMarketCandidate, type SkillMarketDetail,
} from "../../../services/extensions"
import type { ResourceScope } from "./scope"

export function createMarketInstall(
  scope: ResourceScope,
  skillScope: () => SkillInventoryScope | undefined,
  refreshSkillLibrary: (directory: string) => Promise<void>,
) {
  const { setNotice, setPanelError, setPanelNotice, notifyResourceChange } = scope
  const marketRiskLabel = (level: SkillMarketDetail["risk"]["level"]) => t(`skill.market_risk.${level}`)
  let marketConfirmOpen = false
  const [marketQuery, setMarketQuery] = createSignal("")
  const [marketSearchResult, setMarketSearchResult] = createSignal<{ query: string; items: SkillMarketCandidate[] }>()
  const [marketDetail, setMarketDetail] = createSignal<SkillMarketDetail>()
  const [marketPolicy, setMarketPolicy] = createSignal<"allow" | "deny">("deny")
  const [marketLoading, setMarketLoading] = createSignal(false)
  let searchSequence = 0
  let detailSequence = 0
  function resetMarket() {
    ++searchSequence
    ++detailSequence
    setMarketLoading(false)
    setMarketSearchResult(undefined)
    setMarketDetail(undefined)
  }

  onCleanup(() => {
    ++searchSequence
    ++detailSequence
  })

  async function handleMarketSearch() {
    const owner = skillScope()
    const query = marketQuery().trim()
    if (!owner || marketLoading() || query.length < 2) return
    resetMarket()
    const sequence = searchSequence
    const owns = () => sequence === searchSequence && skillScope() === owner
    setMarketLoading(true)
    setNotice(undefined)
    try {
      const items = await searchSkillMarket(query, owner.authority)
      if (owns()) setMarketSearchResult({ query, items })
    } catch (error) {
      if (owns()) setPanelError(error)
    } finally {
      if (owns()) setMarketLoading(false)
    }
  }

  async function handleMarketInspect(candidate: SkillMarketCandidate) {
    const owner = skillScope()
    if (!owner || marketLoading()) return
    const sequence = ++detailSequence
    const owns = () => sequence === detailSequence && skillScope() === owner
    setMarketLoading(true)
    setNotice(undefined)
    setMarketDetail(undefined)
    try {
      const detail = await inspectSkillMarket(candidate.id, owner.authority)
      if (!owns()) return
      setMarketDetail(detail)
      setMarketPolicy(detail.recommended_policy)
    } catch (error) {
      if (owns()) setPanelError(error)
    } finally {
      if (owns()) setMarketLoading(false)
    }
  }

  async function handleMarketInstall(detail: SkillMarketDetail) {
    const owner = skillScope()
    if (!owner || detail.installed || marketLoading() || marketConfirmOpen || marketDetail() !== detail) return
    const { directory, authority } = owner
    const { id, hash } = detail
    const policy = marketPolicy()
    const sequence = ++detailSequence
    const owns = () => sequence === detailSequence && skillScope() === owner
    marketConfirmOpen = true
    let approved = false
    try {
      approved = await nativeConfirm(
        t("skill.market_install_confirm", {
          name: detail.name,
          source: detail.repository,
          hash,
          risk: marketRiskLabel(detail.risk.level),
          policy: t(`skill.policy.${policy}`),
        }),
        { openingGuard: () => owns() && !marketLoading() && marketDetail() === detail },
      )
    } finally {
      marketConfirmOpen = false
    }
    if (!approved || !owns() || marketLoading() || marketDetail() !== detail || marketPolicy() !== policy) return
    setMarketLoading(true)
    setMarketDetail(undefined)
    setNotice(undefined)
    try {
      let installed: Awaited<ReturnType<typeof installSkillMarket>>
      try {
        installed = await installSkillMarket(id, hash, policy, authority)
      } catch (error) {
        if (owns()) setPanelError(error)
        return
      }
      if (!owns()) return
      const vars = () => ({ name: installed.name })
      if (policy === "deny") {
        setPanelNotice("skill.policy.deny", {
          tone: "warning",
          details: `${installed.name} · ${t("skill.policy")}: ${t("skill.policy.deny")}`,
        })
      } else {
        setPanelNotice("skill.market_install_success", { vars, tone: "success" })
      }
      setMarketDetail({ ...detail, installed: true })
      setMarketSearchResult((result) => {
        if (!result) return
        return {
          ...result,
          items: result.items.map((item) => (item.id === detail.id ? { ...item, installed: true } : item)),
        }
      })
      try {
        if (directory) await refreshSkillLibrary(directory)
      } catch (error) {
        if (owns()) setPanelNotice("skill.market_install_success", { vars, tone: "warning", details: formatErrorDetails(error) })
      }
      if (owns()) runPostCommitUiEffect({ title: t("skill.market_install_success", vars()) }, notifyResourceChange)
    } finally {
      if (owns()) setMarketLoading(false)
    }
  }

  return {
    marketRiskLabel, marketQuery, setMarketQuery, marketSearchResult, marketDetail, setMarketDetail,
    marketPolicy, setMarketPolicy, marketLoading, resetMarket, handleMarketSearch, handleMarketInspect,
    handleMarketInstall,
  }
}
