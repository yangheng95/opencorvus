import type { ArtifactCatalogEntry } from "@opencorvus-ai/plugin/artifact-catalog"
import { localeTag, t } from "./i18n"

/** Publication numbers belong to the task catalog, independent of list order. */
export function deliverySnapshotLabels(entries: readonly ArtifactCatalogEntry[]) {
  const labels = new Map<string, string>()
  const numbers = new Intl.NumberFormat(localeTag())
  for (const { locator, version } of entries) {
    if (version.state !== "immutable" || locator.source === "engine_artifact") continue
    const snapshot = locator.source === "task_artifact_resource" ? locator.ref.snapshot : locator.snapshot
    labels.set(snapshot.snapshot_id, `${t("chat.artifacts.snapshot_kind")} ${numbers.format(version.publication_sequence)}`)
  }
  return labels
}
