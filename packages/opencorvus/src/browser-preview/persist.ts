import { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE } from "@/engine/artifact-catalog-constants"

export { BROWSER_PREVIEW_EVIDENCE_ARTIFACT_TYPE }

export {
  BROWSER_PREVIEW_EVIDENCE_KIND,
  resolvePreviewResourceRoles,
  PersistedBrowserPreviewTarget,
  PersistedBrowserPreviewEvidence,
  PublicBrowserPreviewEvidence,
} from "./persist.schema"
export {
  persistBrowserPreviewTarget,
  promoteBrowserPreviewTarget,
  findRecentBrowserPreviewTargets,
  findBrowserPreviewTargetByID,
} from "./persist.targets"
export {
  readBrowserPreviewEvidenceByRow,
  readBrowserPreviewEvidenceByID,
  readBrowserPreviewEvidenceCapture,
  readBrowserPreviewEvidenceArtifact,
  publicBrowserPreviewEvidence,
  latestBrowserPreviewEvidenceIDs,
} from "./persist.read"
export {
  type PersistBrowserPreviewEvidenceInput,
  persistBrowserPreviewEvidence,
  persistBrowserPreviewEvidenceBatch,
} from "./persist.commit"
export {
  resolveRuntimeRelativePath,
  normalizeRuntimePathRefs,
  stripRuntimePathRefs,
  collectRuntimePathRefs,
} from "./persist.paths"
