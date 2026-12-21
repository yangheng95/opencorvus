// ABI means Application Binary Interface.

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
  OMNICHANNEL_SCHEMA_VERSION,
  OmnichannelPublishableArtifactInputSchema,
  OmnichannelArtifactTypeSchema,
  parseOmnichannelArtifact,
  type OmnichannelArtifactType,
} from "../lib/omnichannel-distribution/artifacts"

const expectedSources: Readonly<Record<OmnichannelArtifactType, readonly OmnichannelArtifactType[]>> = {
  "omnichannel-distribution/campaign-brief": [],
  "omnichannel-distribution/channel-spec-dossier": ["omnichannel-distribution/campaign-brief"],
  "omnichannel-distribution/rights-compliance-matrix": ["omnichannel-distribution/campaign-brief"],
  "omnichannel-distribution/channel-pack": [
    "omnichannel-distribution/channel-spec-dossier",
    "omnichannel-distribution/rights-compliance-matrix",
  ],
  "omnichannel-distribution/measurement-plan": [
    "omnichannel-distribution/channel-spec-dossier",
    "omnichannel-distribution/rights-compliance-matrix",
  ],
  "omnichannel-distribution/distribution-plan": [
    "omnichannel-distribution/channel-pack",
    "omnichannel-distribution/measurement-plan",
  ],
  "omnichannel-distribution/readiness-review": ["omnichannel-distribution/distribution-plan"],
  "omnichannel-distribution/delivery": [
    "omnichannel-distribution/campaign-brief",
    "omnichannel-distribution/channel-spec-dossier",
    "omnichannel-distribution/rights-compliance-matrix",
    "omnichannel-distribution/channel-pack",
    "omnichannel-distribution/measurement-plan",
    "omnichannel-distribution/distribution-plan",
    "omnichannel-distribution/readiness-review",
  ],
}

const producerByType: Readonly<Record<OmnichannelArtifactType, string>> = {
  "omnichannel-distribution/campaign-brief": "distribution-brief-planner",
  "omnichannel-distribution/channel-spec-dossier": "channel-spec-researcher",
  "omnichannel-distribution/rights-compliance-matrix": "rights-compliance-analyst",
  "omnichannel-distribution/channel-pack": "channel-adaptation-producer",
  "omnichannel-distribution/measurement-plan": "distribution-measurement-planner",
  "omnichannel-distribution/distribution-plan": "distribution-plan-synthesizer",
  "omnichannel-distribution/readiness-review": "distribution-readiness-reviewer",
  "omnichannel-distribution/delivery": "omnichannel-delivery-owner",
}

const labels: Readonly<Record<OmnichannelArtifactType, string>> = {
  "omnichannel-distribution/campaign-brief": "Omnichannel campaign brief",
  "omnichannel-distribution/channel-spec-dossier": "Omnichannel channel specification dossier",
  "omnichannel-distribution/rights-compliance-matrix": "Omnichannel rights and compliance matrix",
  "omnichannel-distribution/channel-pack": "Omnichannel channel adaptation pack",
  "omnichannel-distribution/measurement-plan": "Omnichannel measurement plan",
  "omnichannel-distribution/distribution-plan": "Omnichannel joined distribution plan",
  "omnichannel-distribution/readiness-review": "Omnichannel readiness review",
  "omnichannel-distribution/delivery": "Omnichannel delivery bundle",
}

export default tool({
  description: "Validate and publish one strict omnichannel-distribution Artifact with exact typed predecessors and immutable resources.",
  args: {
    artifact: OmnichannelPublishableArtifactInputSchema,
    resource_set: TaskArtifactResourceSetLocatorSchema.nullable(),
    predecessor_artifact_locators: tool.schema.array(EngineArtifactLocatorSchema).describe("Exact typed Engine Artifact predecessors required by this stage; use [] for a root stage. Original file evidence is selected separately through real read/select and retained by the Host in output provenance."),
  },
  async execute(args, context) {
    const artifactType = args.artifact.artifact_type
    assertArtifactProducer(artifactType, producerByType[artifactType], context.agent)
    const payload = parseOmnichannelArtifact(artifactType, args.artifact.payload)
    const expected = expectedSources[artifactType]
    if (args.predecessor_artifact_locators.length !== expected.length) {
      throw new Error(`${artifactType} requires ${expected.length} exact typed predecessor Artifact locator(s)`)
    }
    const batch = await readExactArtifactsSettled(context.host.engineArtifacts, args.predecessor_artifact_locators)
    if (batch.diagnostics.length > 0) {
      throw new AggregateError(
        batch.diagnostics.map((item) => item.error),
        "Omnichannel Distribution predecessor read failed",
      )
    }
    const observedTypes = new Set<OmnichannelArtifactType>()
    for (const read of batch.reads) {
      const envelope = inspectEngineArtifactEnvelope(read, { schemaVersion: OMNICHANNEL_SCHEMA_VERSION })
      const sourceType = OmnichannelArtifactTypeSchema.parse(envelope.artifact_type)
      if (!expected.includes(sourceType) || observedTypes.has(sourceType)) {
        throw new Error(`${artifactType} received an unexpected or duplicate source ${sourceType}`)
      }
      inspectEngineArtifactEnvelope(read, {
        artifactType: sourceType,
        schemaVersion: OMNICHANNEL_SCHEMA_VERSION,
        producer: {
          ownerKind: "projected-worker",
          expertSquadID: "omnichannel-distribution",
          agentID: producerByType[sourceType],
        },
      })
      parseOmnichannelArtifact(sourceType, envelope.payload)
      observedTypes.add(sourceType)
    }
    if (expected.some((sourceType) => !observedTypes.has(sourceType))) {
      throw new Error(`${artifactType} is missing a required typed predecessor`)
    }
    const deliveryPublication = artifactType === "omnichannel-distribution/delivery"
    if (deliveryPublication !== Boolean(args.resource_set)) {
      throw new Error(
        deliveryPublication
          ? "omnichannel-distribution/delivery requires its exact bundle resource set"
          : "Only omnichannel-distribution/delivery may publish file resources",
      )
    }
    const resources = args.resource_set ? await context.host.taskArtifacts.resources(args.resource_set) : []
    if ("canonical_manifest_path" in payload) {
      const root = payload.canonical_manifest_path.slice(0, payload.canonical_manifest_path.lastIndexOf("/") + 1)
      bindArtifactDeliveryResources(artifactType, resources, [
        { role: "canonical_manifest_path", path: payload.canonical_manifest_path, mediaType: "application/json" },
        { role: "canonical_schedule_path", path: payload.canonical_schedule_path, mediaType: "text/csv" },
        ...payload.channel_directories.map(path => ({ role: "channel_directories", path: root + path, directory: true })),
      ])
    }
    await selectExactArtifactSources(
      context.host.engineArtifacts,
      batch.reads,
      `Typed predecessors for ${artifactType}`,
    )
    context.metadata({ title: `Omnichannel Distribution: ${artifactType.split("/")[1]}` })
    const publication = await context.host.engineArtifacts.publish({
      artifact_type: artifactType,
      schema_version: OMNICHANNEL_SCHEMA_VERSION,
      label: labels[artifactType],
      payload,
      resources,
    })
    return JSON.stringify({
      artifact_type: artifactType,
      schema_version: OMNICHANNEL_SCHEMA_VERSION,
      locator: publication.locator,
      artifact_sha256: publication.sha256,
    })
  },
})
