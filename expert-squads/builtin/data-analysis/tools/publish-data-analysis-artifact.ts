// ABI means Application Binary Interface. JSON means JavaScript Object Notation.
// SHA-256 means Secure Hash Algorithm 256-bit.

import {
  bindArtifactDeliveryResources,
  inspectEngineArtifactEnvelope,
  readExactArtifactsSettled,
  assertArtifactProducer,
  selectExactArtifactSources,
  tool,
} from "@opencorvus-ai/plugin"
import {
  DataAnalysisArtifactLabels,
  DataAnalysisPublishableArtifactInputSchema,
  DataAnalysisArtifactTypeSchema,
  DATAANALYSIS_TERMINAL_ARTIFACT_TYPE,
  parseDataAnalysisArtifact,
  type DataAnalysisArtifactType,
} from "../lib/data-analysis/artifacts"

const expectedSources: Readonly<Record<DataAnalysisArtifactType, readonly DataAnalysisArtifactType[]>> = {
  "data-analysis/analysis-charter": [],
  "data-analysis/data-dossier": ["data-analysis/analysis-charter"],
  "data-analysis/performance-analysis": ["data-analysis/data-dossier"],
  "data-analysis/segment-analysis": ["data-analysis/data-dossier"],
  "data-analysis/insight-brief": ["data-analysis/performance-analysis", "data-analysis/segment-analysis"],
  "data-analysis/audit": ["data-analysis/insight-brief"],
  "data-analysis/report": ["data-analysis/analysis-charter", "data-analysis/data-dossier", "data-analysis/performance-analysis", "data-analysis/segment-analysis", "data-analysis/insight-brief", "data-analysis/audit"],
}

const producerByType: Readonly<Record<DataAnalysisArtifactType, string>> = {
  "data-analysis/analysis-charter": "data-analysis-planner",
  "data-analysis/data-dossier": "data-analysis-data-steward",
  "data-analysis/performance-analysis": "data-analysis-performance-analyst",
  "data-analysis/segment-analysis": "data-analysis-segment-analyst",
  "data-analysis/insight-brief": "data-analysis-insight-synthesizer",
  "data-analysis/audit": "data-analysis-fact-checker",
  "data-analysis/report": "data-analysis-report-writer",
}

export default tool({
  description: "Validate and publish one complete data-analysis Artifact ABI value. Supply artifact_type, payload, resource_set and predecessor_artifact_locators together inside the single artifact object; resource_set is null for stages and the exact immutable resource set for the report.",
  args: {
    artifact: DataAnalysisPublishableArtifactInputSchema,
  },
  async execute(input, context) {
    const args = input.artifact
    const artifactType = args.artifact_type
    assertArtifactProducer(artifactType, producerByType[artifactType], context.agent)
    const payload = parseDataAnalysisArtifact(artifactType, args.payload)
    const expected = expectedSources[artifactType]
    if (args.predecessor_artifact_locators.length !== expected.length) {
      throw new Error(artifactType + " requires " + expected.length + " exact typed predecessor Artifact locator(s)")
    }
    const batch = await readExactArtifactsSettled(context.host.engineArtifacts, args.predecessor_artifact_locators)
    if (batch.diagnostics.length > 0) {
      throw new AggregateError(batch.diagnostics.map((item) => item.error), "Data Analysis & Business Insights predecessor read failed")
    }
    const observedTypes = new Set<DataAnalysisArtifactType>()
    for (const read of batch.reads) {
      const envelope = inspectEngineArtifactEnvelope(read, { schemaVersion: 1 })
      const sourceType = DataAnalysisArtifactTypeSchema.parse(envelope.artifact_type)
      if (!expected.includes(sourceType) || observedTypes.has(sourceType)) {
        throw new Error(artifactType + " received an unexpected or duplicate source " + sourceType)
      }
      inspectEngineArtifactEnvelope(read, {
        artifactType: sourceType,
        schemaVersion: 1,
        producer: {
          ownerKind: "projected-worker",
          expertSquadID: "data-analysis",
          agentID: producerByType[sourceType],
        },
      })
      parseDataAnalysisArtifact(sourceType, envelope.payload)
      observedTypes.add(sourceType)
    }
    if (expected.some((sourceType) => !observedTypes.has(sourceType))) {
      throw new Error(artifactType + " is missing a required typed predecessor")
    }
    const isTerminal = artifactType === DATAANALYSIS_TERMINAL_ARTIFACT_TYPE
    if (isTerminal !== (args.resource_set !== null)) {
      throw new Error(
        isTerminal
          ? "data-analysis/report requires the exact canonical report resource set"
          : artifactType + " must not attach a terminal report resource set",
      )
    }
    const resources = args.resource_set ? await context.host.taskArtifacts.resources(args.resource_set) : []
    if ("markdown_path" in payload.details)
      bindArtifactDeliveryResources(artifactType, resources, [{ role: "markdown_path", path: payload.details.markdown_path, mediaType: "text/markdown" }])
    await selectExactArtifactSources(context.host.engineArtifacts, batch.reads, "Typed predecessors for " + artifactType)
    const publication = await context.host.engineArtifacts.publish({
      artifact_type: artifactType,
      schema_version: 1,
      label: DataAnalysisArtifactLabels[artifactType],
      payload,
      resources,
    })
    return JSON.stringify({
      artifact_type: artifactType,
      schema_version: 1,
      locator: publication.locator,
      artifact_sha256: publication.sha256,
    })
  },
})
