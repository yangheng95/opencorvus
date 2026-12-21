// ABI means Application Binary Interface. JSON means JavaScript Object Notation.
// SHA-256 means Secure Hash Algorithm 256-bit.

import {
  bindArtifactDeliveryResources,
  EngineArtifactLocatorSchema,
  TaskArtifactResourceSetLocatorSchema,
  inspectEngineArtifactEnvelope,
  readExactArtifactsSettled,
  assertArtifactProducer,
  selectExactArtifactSources,
  tool,
} from "@opencorvus-ai/plugin"
import {
  SalesStrategyArtifactLabels,
  SalesStrategyPublishableArtifactInputSchema,
  SalesStrategyArtifactTypeSchema,
  SALESSTRATEGY_TERMINAL_ARTIFACT_TYPE,
  parseSalesStrategyArtifact,
  type SalesStrategyArtifactType,
} from "../lib/sales-strategy/artifacts"

const expectedSources: Readonly<Record<SalesStrategyArtifactType, readonly SalesStrategyArtifactType[]>> = {
  "sales-strategy/research-charter": [],
  "sales-strategy/customer-dossier": ["sales-strategy/research-charter"],
  "sales-strategy/opportunity-analysis": ["sales-strategy/customer-dossier"],
  "sales-strategy/positioning-analysis": ["sales-strategy/customer-dossier"],
  "sales-strategy/strategy-brief": ["sales-strategy/opportunity-analysis", "sales-strategy/positioning-analysis"],
  "sales-strategy/audit": ["sales-strategy/strategy-brief"],
  "sales-strategy/playbook": ["sales-strategy/research-charter", "sales-strategy/customer-dossier", "sales-strategy/opportunity-analysis", "sales-strategy/positioning-analysis", "sales-strategy/strategy-brief", "sales-strategy/audit"],
}

const producerByType: Readonly<Record<SalesStrategyArtifactType, string>> = {
  "sales-strategy/research-charter": "sales-strategy-planner",
  "sales-strategy/customer-dossier": "sales-customer-researcher",
  "sales-strategy/opportunity-analysis": "sales-opportunity-analyst",
  "sales-strategy/positioning-analysis": "sales-positioning-analyst",
  "sales-strategy/strategy-brief": "sales-strategy-synthesizer",
  "sales-strategy/audit": "sales-strategy-fact-checker",
  "sales-strategy/playbook": "sales-playbook-writer",
}

export default tool({
  description: "Validate and publish one complete sales-strategy Artifact ABI value with exact sources and immutable resources.",
  args: {
    artifact: SalesStrategyPublishableArtifactInputSchema,
    resource_set: TaskArtifactResourceSetLocatorSchema.nullable(),
    predecessor_artifact_locators: tool.schema.array(EngineArtifactLocatorSchema).describe("Exact typed Engine Artifact predecessors required by this stage; use [] for a root stage. Original file evidence is selected separately through real read/select and retained by the Host in output provenance."),
  },
  async execute(args, context) {
    const artifactType = args.artifact.artifact_type
    assertArtifactProducer(artifactType, producerByType[artifactType], context.agent)
    const payload = parseSalesStrategyArtifact(artifactType, args.artifact.payload)
    const expected = expectedSources[artifactType]
    if (args.predecessor_artifact_locators.length !== expected.length) {
      throw new Error(artifactType + " requires " + expected.length + " exact typed predecessor Artifact locator(s)")
    }
    const batch = await readExactArtifactsSettled(context.host.engineArtifacts, args.predecessor_artifact_locators)
    if (batch.diagnostics.length > 0) {
      throw new AggregateError(batch.diagnostics.map((item) => item.error), "Sales Strategy & Customer Research predecessor read failed")
    }
    const observedTypes = new Set<SalesStrategyArtifactType>()
    for (const read of batch.reads) {
      const envelope = inspectEngineArtifactEnvelope(read, { schemaVersion: 1 })
      const sourceType = SalesStrategyArtifactTypeSchema.parse(envelope.artifact_type)
      if (!expected.includes(sourceType) || observedTypes.has(sourceType)) {
        throw new Error(artifactType + " received an unexpected or duplicate source " + sourceType)
      }
      inspectEngineArtifactEnvelope(read, {
        artifactType: sourceType,
        schemaVersion: 1,
        producer: {
          ownerKind: "projected-worker",
          expertSquadID: "sales-strategy",
          agentID: producerByType[sourceType],
        },
      })
      parseSalesStrategyArtifact(sourceType, envelope.payload)
      observedTypes.add(sourceType)
    }
    if (expected.some((sourceType) => !observedTypes.has(sourceType))) {
      throw new Error(artifactType + " is missing a required typed predecessor")
    }
    const isTerminal = artifactType === SALESSTRATEGY_TERMINAL_ARTIFACT_TYPE
    if (isTerminal !== (args.resource_set !== null)) {
      throw new Error(
        isTerminal
          ? "sales-strategy/playbook requires the exact canonical report resource set"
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
      label: SalesStrategyArtifactLabels[artifactType],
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
