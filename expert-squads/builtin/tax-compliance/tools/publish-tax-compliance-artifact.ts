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
  TAX_COMPLIANCE_SCHEMA_VERSION,
  TaxCompliancePublishableArtifactInputSchema,
  TaxComplianceArtifactTypeSchema,
  parseTaxComplianceArtifact,
  type TaxComplianceArtifactType,
} from "../lib/tax-compliance/artifacts"

const expectedSources: Readonly<Record<TaxComplianceArtifactType, readonly TaxComplianceArtifactType[]>> = {
  "tax-compliance/engagement-charter": [],
  "tax-compliance/evidence-dossier": ["tax-compliance/engagement-charter"],
  "tax-compliance/accounting-controls-analysis": ["tax-compliance/evidence-dossier"],
  "tax-compliance/tax-obligation-analysis": ["tax-compliance/evidence-dossier"],
  "tax-compliance/compliance-plan": ["tax-compliance/accounting-controls-analysis", "tax-compliance/tax-obligation-analysis"],
  "tax-compliance/audit": ["tax-compliance/compliance-plan"],
  "tax-compliance/report": [
    "tax-compliance/engagement-charter",
    "tax-compliance/evidence-dossier",
    "tax-compliance/accounting-controls-analysis",
    "tax-compliance/tax-obligation-analysis",
    "tax-compliance/compliance-plan",
    "tax-compliance/audit",
  ],
}

const producerByType: Readonly<Record<TaxComplianceArtifactType, string>> = {
  "tax-compliance/engagement-charter": "tax-compliance-engagement-planner",
  "tax-compliance/evidence-dossier": "tax-compliance-authority-researcher",
  "tax-compliance/accounting-controls-analysis": "tax-compliance-accounting-controls-analyst",
  "tax-compliance/tax-obligation-analysis": "tax-compliance-tax-obligation-analyst",
  "tax-compliance/compliance-plan": "tax-compliance-remediation-analyst",
  "tax-compliance/audit": "tax-compliance-fact-checker",
  "tax-compliance/report": "tax-compliance-report-writer",
}

export default tool({
  description: "Validate and publish one Tax Compliance typed Artifact with exact package-owned sources and immutable report resources.",
  args: {
    artifact: TaxCompliancePublishableArtifactInputSchema,
    resource_set: TaskArtifactResourceSetLocatorSchema.nullable(),
    predecessor_artifact_locators: tool.schema.array(EngineArtifactLocatorSchema).describe("Exact typed Engine Artifact predecessors required by this stage; use [] for a root stage. Original file evidence is selected separately through real read/select and retained by the Host in output provenance."),
  },
  async execute(args, context) {
    const artifactType = args.artifact.artifact_type
    assertArtifactProducer(artifactType, producerByType[artifactType], context.agent)
    const payload = parseTaxComplianceArtifact(artifactType, args.artifact.payload)
    const expected = expectedSources[artifactType]
    if (args.predecessor_artifact_locators.length !== expected.length) {
      throw new Error(`${artifactType} requires ${expected.length} exact typed predecessor Artifact locator(s)`)
    }
    const batch = await readExactArtifactsSettled(context.host.engineArtifacts, args.predecessor_artifact_locators)
    if (batch.diagnostics.length > 0) {
      throw new AggregateError(batch.diagnostics.map((item) => item.error), "Tax Compliance predecessor read failed")
    }
    const observedTypes = new Set<TaxComplianceArtifactType>()
    for (const read of batch.reads) {
      const envelope = inspectEngineArtifactEnvelope(read, { schemaVersion: TAX_COMPLIANCE_SCHEMA_VERSION })
      const sourceType = TaxComplianceArtifactTypeSchema.parse(envelope.artifact_type)
      if (!expected.includes(sourceType) || observedTypes.has(sourceType)) {
        throw new Error(`${artifactType} received an unexpected or duplicate source ${sourceType}`)
      }
      inspectEngineArtifactEnvelope(read, {
        artifactType: sourceType,
        schemaVersion: TAX_COMPLIANCE_SCHEMA_VERSION,
        producer: {
          ownerKind: "projected-worker",
          expertSquadID: "tax-compliance",
          agentID: producerByType[sourceType],
        },
      })
      parseTaxComplianceArtifact(sourceType, envelope.payload)
      observedTypes.add(sourceType)
    }
    if (expected.some((sourceType) => !observedTypes.has(sourceType))) {
      throw new Error(`${artifactType} is missing a required typed predecessor`)
    }
    const reportPublication = artifactType === "tax-compliance/report"
    if (reportPublication !== Boolean(args.resource_set)) {
      throw new Error(reportPublication ? "tax-compliance/report requires its exact Markdown resource set" : "Only tax-compliance/report may publish file resources")
    }
    const resources = args.resource_set ? await context.host.taskArtifacts.resources(args.resource_set) : []
    if ("markdown_path" in payload)
      bindArtifactDeliveryResources(artifactType, resources, [{ role: "markdown_path", path: payload.markdown_path, mediaType: "text/markdown" }])
    await selectExactArtifactSources(context.host.engineArtifacts, batch.reads, `Typed predecessors for ${artifactType}`)
    context.metadata({ title: `Tax Compliance: ${artifactType.split("/")[1]}` })
    const publication = await context.host.engineArtifacts.publish({
      artifact_type: artifactType,
      schema_version: TAX_COMPLIANCE_SCHEMA_VERSION,
      label: artifactType,
      payload,
      resources,
    })
    return JSON.stringify({
      artifact_type: artifactType,
      schema_version: TAX_COMPLIANCE_SCHEMA_VERSION,
      locator: publication.locator,
      artifact_sha256: publication.sha256,
    })
  },
})
