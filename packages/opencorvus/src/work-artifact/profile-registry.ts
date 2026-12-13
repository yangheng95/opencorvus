export const WORK_ARTIFACT_PROFILE_IDS = ["office.presentation@1", "office.document@1", "office.spreadsheet@1"] as const
export type WorkArtifactProfileID = (typeof WORK_ARTIFACT_PROFILE_IDS)[number]

const WORK_ARTIFACT_OPERATION_IDS = ["inspect", "author", "validate", "deliver"] as const
type WorkArtifactOperationID = (typeof WORK_ARTIFACT_OPERATION_IDS)[number]

export const WORK_ARTIFACT_TOOL_IDS = [
  "work_artifact_inspect",
  "work_artifact_author",
  "work_artifact_validate",
  "work_artifact_deliver",
] as const

/** Named so the delivery authority can match on it instead of a SQL string literal. */
export const WORK_ARTIFACT_VALIDATE_TOOL_ID = "work_artifact_validate" as const
/**
 * Named for the same reason, and because prose that grants or withholds a Tool
 * must not reach for it by array position: `delegate-agent.ts` addressed these
 * as `WORK_ARTIFACT_TOOL_IDS[0]` / `[2]` / `[3]`, so reordering the array above
 * would have rewritten what a sub-agent is told it may do, with no compile
 * error and no test covering the sentence.
 */
export const WORK_ARTIFACT_INSPECT_TOOL_ID = "work_artifact_inspect" as const
export const WORK_ARTIFACT_DELIVER_TOOL_ID = "work_artifact_deliver" as const

export const WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS = ["work_artifact_deliver"] as const
/** Shared author/reviewer prerequisites; publication remains with the delivery owner. */
export const WORK_ARTIFACT_SKILL_REQUIRED_TOOL_IDS = WORK_ARTIFACT_TOOL_IDS.filter(
  (id) => !(WORK_ARTIFACT_PARENT_ONLY_TOOL_IDS as readonly string[]).includes(id),
)
const WORK_ARTIFACT_TOOL_SCHEMA_REVISION = "work-artifact-office@35" as const
export const OFFICE_SPREADSHEET_PLAN_LIMITS = Object.freeze({
  sheets: 16,
  columns: 26,
  rows: 200,
  chartsPerSheet: 8,
  minColumnWidth: 1,
  maxColumnWidth: 80,
})
export const OFFICE_DOCUMENT_PLAN_LIMITS = Object.freeze({
  pageWidthCm: 21,
  pageHeightCm: 29.7,
  portraitChartWidthCm: 16.5,
  blocks: 160,
  tableColumns: 12,
  tableRows: 100,
  totalTableCells: 1_500,
  cellCharacters: 2_000,
  maxColumnWidthTwips: 31_680,
})
export const OFFICE_PRESENTATION_PROFILE_LIMITS = Object.freeze({
  inputBytes: 80 * 1024 * 1024,
  outputBytes: 80 * 1024 * 1024,
  pagesOrFrames: 40,
  wallClockMs: 120_000,
  parserWallClockMs: 30_000,
})
export type WorkArtifactProfile = Readonly<{
  id: WorkArtifactProfileID
  mimeTypes: readonly string[]
  operations: readonly WorkArtifactOperationID[]
  toolSchemaRevision: string
  skillName: "work-artifacts"
  skillResources: readonly string[]
  runtimes: readonly string[]
  releaseTargets: readonly Readonly<{ os: "darwin" | "linux" | "win32"; arch: "arm64" | "x64" }>[]
  qualification:
    | "office-presentation-packaged-lifecycle@1"
    | "office-document-packaged-lifecycle@1"
    | "office-spreadsheet-packaged-lifecycle@1"
  networkIsolation: "adapter_inputs_only"
  limits: Readonly<{
    inputBytes: number
    outputBytes: number
    pagesOrFrames: number
    wallClockMs: number
    parserWallClockMs: number
  }>
}>

const officePresentationProfile: WorkArtifactProfile = Object.freeze({
  id: "office.presentation@1",
  mimeTypes: Object.freeze(["application/vnd.openxmlformats-officedocument.presentationml.presentation"]),
  operations: WORK_ARTIFACT_OPERATION_IDS,
  toolSchemaRevision: WORK_ARTIFACT_TOOL_SCHEMA_REVISION,
  skillName: "work-artifacts",
  skillResources: Object.freeze([
    "references/common-lifecycle.md",
    "references/design-craft.md",
    "references/office-presentation.md",
    "references/review.md",
    "references/security.md",
  ]),
  runtimes: Object.freeze(["officecli"]),
  releaseTargets: Object.freeze([
    Object.freeze({ os: "win32", arch: "x64" }),
    Object.freeze({ os: "darwin", arch: "x64" }),
    Object.freeze({ os: "darwin", arch: "arm64" }),
    Object.freeze({ os: "linux", arch: "x64" }),
    Object.freeze({ os: "linux", arch: "arm64" }),
  ]),
  qualification: "office-presentation-packaged-lifecycle@1",
  networkIsolation: "adapter_inputs_only",
  limits: OFFICE_PRESENTATION_PROFILE_LIMITS,
})

const profiles = new Map<WorkArtifactProfileID, WorkArtifactProfile>([
  ["office.presentation@1", officePresentationProfile],
])

for (const [id, mime, reference, qualification] of [
  [
    "office.document@1",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "references/office-document.md",
    "office-document-packaged-lifecycle@1",
  ],
  [
    "office.spreadsheet@1",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "references/office-spreadsheet.md",
    "office-spreadsheet-packaged-lifecycle@1",
  ],
] as const) {
  profiles.set(
    id,
    Object.freeze({
      ...officePresentationProfile,
      id,
      mimeTypes: Object.freeze([mime]),
      toolSchemaRevision: WORK_ARTIFACT_TOOL_SCHEMA_REVISION,
      skillResources: Object.freeze([
        "references/common-lifecycle.md",
        "references/design-craft.md",
        reference,
        "references/review.md",
        "references/security.md",
      ]),
      qualification,
    }),
  )
}

export const WorkArtifactProfileRegistry = Object.freeze({
  require(id: WorkArtifactProfileID): WorkArtifactProfile {
    const profile = profiles.get(id)
    if (!profile) throw new Error(`Unknown qualified Work Artifact profile: ${id}`)
    return profile
  },
})
