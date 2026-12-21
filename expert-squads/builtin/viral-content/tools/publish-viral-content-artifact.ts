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
  VIRAL_CONTENT_SCHEMA_VERSION,
  ViralContentPublishableArtifactInputSchema,
  ViralContentArtifactTypeSchema,
  parseViralContentArtifact,
  type ViralContentArtifactType,
} from "../lib/viral-content/artifacts"

const expectedSources: Readonly<Record<ViralContentArtifactType, readonly ViralContentArtifactType[]>> = {
  "viral-content/campaign-brief": [],
  "viral-content/audience-dossier": ["viral-content/campaign-brief"],
  "viral-content/trend-dossier": ["viral-content/campaign-brief"],
  "viral-content/concept-set": ["viral-content/audience-dossier", "viral-content/trend-dossier"],
  "viral-content/copy-pack": ["viral-content/concept-set"],
  "viral-content/review": ["viral-content/copy-pack"],
  "viral-content/delivery": [
    "viral-content/campaign-brief",
    "viral-content/audience-dossier",
    "viral-content/trend-dossier",
    "viral-content/concept-set",
    "viral-content/copy-pack",
    "viral-content/review",
  ],
}

const producerByType: Readonly<Record<ViralContentArtifactType, string>> = {
  "viral-content/campaign-brief": "viral-brief-strategist",
  "viral-content/audience-dossier": "viral-audience-researcher",
  "viral-content/trend-dossier": "viral-trend-researcher",
  "viral-content/concept-set": "viral-concept-strategist",
  "viral-content/copy-pack": "viral-copy-producer",
  "viral-content/review": "viral-content-reviewer",
  "viral-content/delivery": "viral-delivery-owner",
}

const labels: Readonly<Record<ViralContentArtifactType, string>> = {
  "viral-content/campaign-brief": "Viral content campaign brief",
  "viral-content/audience-dossier": "Viral content audience dossier",
  "viral-content/trend-dossier": "Viral content trend dossier",
  "viral-content/concept-set": "Viral content concept set",
  "viral-content/copy-pack": "Viral content copy pack",
  "viral-content/review": "Viral content independent review",
  "viral-content/delivery": "Viral content campaign delivery",
}

export default tool({
  description: "Validate and publish one strict viral-content Artifact with exact typed predecessors and immutable resources. Publish viral-content/delivery before any interactive Artifact and give it exactly the six typed campaign predecessors; never include snapshot, document@1, table@1, or other interactive Artifact locators.",
  args: {
    artifact: ViralContentPublishableArtifactInputSchema,
    resource_set: TaskArtifactResourceSetLocatorSchema.nullable(),
    predecessor_artifact_locators: tool.schema.array(EngineArtifactLocatorSchema).describe(
      "Exact typed predecessor locators only. viral-content/delivery requires exactly campaign-brief, audience-dossier, trend-dossier, concept-set, copy-pack, and review; exclude snapshots and interactive Artifacts.",
    ),
  },
  async execute(args, context) {
    const artifactType = args.artifact.artifact_type
    assertArtifactProducer(artifactType, producerByType[artifactType], context.agent)
    const payload = parseViralContentArtifact(artifactType, args.artifact.payload)
    const expected = expectedSources[artifactType]
    if (args.predecessor_artifact_locators.length !== expected.length) {
      throw new Error(
        `${artifactType} requires exactly ${expected.length} typed predecessor locator(s), received ${args.predecessor_artifact_locators.length}; exclude snapshot and interactive Artifact locators`,
      )
    }
    const batch = await readExactArtifactsSettled(context.host.engineArtifacts, args.predecessor_artifact_locators)
    if (batch.diagnostics.length > 0) {
      throw new AggregateError(batch.diagnostics.map((item) => item.error), "Viral Content predecessor read failed")
    }
    const observedTypes = new Set<ViralContentArtifactType>()
    for (const read of batch.reads) {
      const envelope = inspectEngineArtifactEnvelope(read, { schemaVersion: VIRAL_CONTENT_SCHEMA_VERSION })
      const sourceType = ViralContentArtifactTypeSchema.parse(envelope.artifact_type)
      if (!expected.includes(sourceType) || observedTypes.has(sourceType)) {
        throw new Error(`${artifactType} received an unexpected or duplicate source ${sourceType}`)
      }
      inspectEngineArtifactEnvelope(read, {
        artifactType: sourceType,
        schemaVersion: VIRAL_CONTENT_SCHEMA_VERSION,
        producer: {
          ownerKind: "projected-worker",
          expertSquadID: "viral-content",
          agentID: producerByType[sourceType],
        },
      })
      parseViralContentArtifact(sourceType, envelope.payload)
      observedTypes.add(sourceType)
    }
    if (expected.some((sourceType) => !observedTypes.has(sourceType))) {
      throw new Error(`${artifactType} is missing a required typed predecessor`)
    }
    const deliveryPublication = artifactType === "viral-content/delivery"
    if (deliveryPublication !== Boolean(args.resource_set)) {
      throw new Error(
        deliveryPublication
          ? "viral-content/delivery requires its exact campaign resource set"
          : "Only viral-content/delivery may publish file resources",
      )
    }
    const resources = args.resource_set ? await context.host.taskArtifacts.resources(args.resource_set) : []
    if ("canonical_markdown_path" in payload) {
      const root = payload.canonical_markdown_path.slice(0, payload.canonical_markdown_path.lastIndexOf("/") + 1)
      bindArtifactDeliveryResources(artifactType, resources, [
        { role: "canonical_markdown_path", path: payload.canonical_markdown_path, mediaType: "text/markdown" },
        { role: "canonical_json_path", path: payload.canonical_json_path, mediaType: "application/json" },
        ...payload.included_assets.map(path => ({ role: "included_assets", path: root + path })),
      ])
    }
    await selectExactArtifactSources(
      context.host.engineArtifacts,
      batch.reads,
      `Typed predecessors for ${artifactType}`,
    )
    context.metadata({ title: `Viral Content: ${artifactType.split("/")[1]}` })
    const publication = await context.host.engineArtifacts.publish({
      artifact_type: artifactType,
      schema_version: VIRAL_CONTENT_SCHEMA_VERSION,
      label: labels[artifactType],
      payload,
      resources,
    })
    return JSON.stringify({
      artifact_type: artifactType,
      schema_version: VIRAL_CONTENT_SCHEMA_VERSION,
      locator: publication.locator,
      artifact_sha256: publication.sha256,
    })
  },
})
