import { z } from "zod"
import { describe, expect, test } from "bun:test"
import { payloadPackageSources } from "../../generated/expert-squad-payload"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { CapabilityRefCodec, capabilityRef } from "@opencorvus-ai/util/capability-ref"
import publishCommercialLegalArtifact from "@squads/commercial-legal/tools/publish-commercial-legal-artifact"
import publishDataAnalysisArtifact from "@squads/data-analysis/tools/publish-data-analysis-artifact"
import publishHrOperationsArtifact from "@squads/hr-operations/tools/publish-hr-operations-artifact"
import publishMarketingGrowthArtifact from "@squads/marketing-growth/tools/publish-marketing-growth-artifact"
import publishOmnichannelArtifact from "@squads/omnichannel-distribution/tools/publish-omnichannel-artifact"
import publishSalesStrategyArtifact from "@squads/sales-strategy/tools/publish-sales-strategy-artifact"
import publishSeoGeoArtifact from "@squads/seo-geo/tools/publish-seo-geo-artifact"
import publishTaxComplianceArtifact from "@squads/tax-compliance/tools/publish-tax-compliance-artifact"
import publishViralContentArtifact from "@squads/viral-content/tools/publish-viral-content-artifact"

const publishers = [
  {
    publisher: publishCommercialLegalArtifact,
    artifactTypes: [
      "commercial-legal/matter-charter",
      "commercial-legal/authority-dossier",
      "commercial-legal/contract-analysis",
      "commercial-legal/regulatory-analysis",
      "commercial-legal/legal-strategy",
      "commercial-legal/audit",
      "commercial-legal/report",
    ],
  },
  {
    publisher: publishDataAnalysisArtifact,
    artifactTypes: [
      "data-analysis/analysis-charter",
      "data-analysis/data-dossier",
      "data-analysis/performance-analysis",
      "data-analysis/segment-analysis",
      "data-analysis/insight-brief",
      "data-analysis/audit",
      "data-analysis/report",
    ],
  },
  {
    publisher: publishHrOperationsArtifact,
    artifactTypes: [
      "hr-operations/operating-charter",
      "hr-operations/evidence-dossier",
      "hr-operations/workforce-analysis",
      "hr-operations/process-analysis",
      "hr-operations/operating-plan-draft",
      "hr-operations/audit",
      "hr-operations/operating-plan",
    ],
  },
  {
    publisher: publishMarketingGrowthArtifact,
    artifactTypes: [
      "marketing-growth/growth-brief",
      "marketing-growth/evidence-dossier",
      "marketing-growth/audience-analysis",
      "marketing-growth/channel-analysis",
      "marketing-growth/growth-strategy",
      "marketing-growth/audit",
      "marketing-growth/campaign-plan",
    ],
  },
  {
    publisher: publishOmnichannelArtifact,
    artifactTypes: [
      "omnichannel-distribution/campaign-brief",
      "omnichannel-distribution/channel-spec-dossier",
      "omnichannel-distribution/rights-compliance-matrix",
      "omnichannel-distribution/channel-pack",
      "omnichannel-distribution/measurement-plan",
      "omnichannel-distribution/distribution-plan",
      "omnichannel-distribution/readiness-review",
      "omnichannel-distribution/delivery",
    ],
  },
  {
    publisher: publishSalesStrategyArtifact,
    artifactTypes: [
      "sales-strategy/research-charter",
      "sales-strategy/customer-dossier",
      "sales-strategy/opportunity-analysis",
      "sales-strategy/positioning-analysis",
      "sales-strategy/strategy-brief",
      "sales-strategy/audit",
      "sales-strategy/playbook",
    ],
  },
  {
    publisher: publishSeoGeoArtifact,
    artifactTypes: [
      "seo-geo/discovery-brief",
      "seo-geo/source-dossier",
      "seo-geo/search-analysis",
      "seo-geo/generative-analysis",
      "seo-geo/discoverability-strategy",
      "seo-geo/audit",
      "seo-geo/optimization-plan",
    ],
  },
  {
    publisher: publishTaxComplianceArtifact,
    artifactTypes: [
      "tax-compliance/engagement-charter",
      "tax-compliance/evidence-dossier",
      "tax-compliance/accounting-controls-analysis",
      "tax-compliance/tax-obligation-analysis",
      "tax-compliance/compliance-plan",
      "tax-compliance/audit",
      "tax-compliance/report",
    ],
  },
  {
    publisher: publishViralContentArtifact,
    artifactTypes: [
      "viral-content/campaign-brief",
      "viral-content/audience-dossier",
      "viral-content/trend-dossier",
      "viral-content/concept-set",
      "viral-content/copy-pack",
      "viral-content/review",
      "viral-content/delivery",
    ],
  },
] as const

describe("built-in typed publisher provider schemas", () => {
  test("distributed manifests declare every existing typed publisher branch", () => {
    for (const { artifactTypes } of publishers) {
      const id = artifactTypes[0].split("/")[0]!
      const tool = id === "omnichannel-distribution" ? "publish-omnichannel-artifact" : `publish-${id}-artifact`
      const loaded = ExpertSquadRegistry.loadEmbeddedPackage(payloadPackageSources.find((entry) => entry.id === id && entry.namespace === "builtin")!)
      const ref = CapabilityRefCodec.encode(capabilityRef({ kind: "tool", source: "package", owner_ref: id, local_ref: `${id}/shared/${tool}` }))
      expect(loaded.manifest.artifact_publishers).toEqual(Object.fromEntries(artifactTypes.map((type) => [type, ref])))
    }
  })
  test("project every published Artifact type as one correlated strict payload branch", () => {
    const projected = publishers.map(({ publisher, artifactTypes }) => {
      const Branch = z.looseObject({
        additionalProperties: z.boolean(),
        properties: z.looseObject({
          artifact_type: z.object({ const: z.string() }),
          payload: z.record(z.string(), z.unknown()),
        }),
        required: z.array(z.string()),
      })
      const schema = z.looseObject({
        properties: z.looseObject({ artifact: z.looseObject({ oneOf: z.array(Branch) }) }),
      }).parse(publisher.introspect().inputSchema)
      const branches = schema.properties.artifact.oneOf
      const payloadSchema = (branch: (typeof branches)[number]) => {
        const payload = branch.properties.payload
        if (typeof payload.$ref !== "string") return payload
        const target = payload.$ref.slice(2).split("/").reduce<unknown>((value, key) => {
          if (!value || typeof value !== "object") throw new Error(`Invalid schema pointer segment ${key}`)
          return (value as Record<string, unknown>)[key.replace(/~1/g, "/").replace(/~0/g, "~")]
        }, schema)
        return z.record(z.string(), z.unknown()).parse(target)
      }
      return {
        artifactTypes: branches.map((branch) => branch.properties.artifact_type.const),
        payloadTypes: branches.map((branch) => payloadSchema(branch).type),
        payloadStrictness: branches.map((branch) => payloadSchema(branch).additionalProperties),
        branchStrictness: branches.map((branch) => branch.additionalProperties),
        required: branches.map((branch) => branch.required),
        expectedArtifactTypes: [...artifactTypes],
      }
    })

    expect(projected).toEqual(
      publishers.map(({ publisher, artifactTypes }) => ({
        artifactTypes: [...artifactTypes],
        payloadTypes: artifactTypes.map(() => "object"),
        payloadStrictness: artifactTypes.map(() => false),
        branchStrictness: artifactTypes.map(() => false),
        required: artifactTypes.map(() => publisher === publishDataAnalysisArtifact
          ? ["artifact_type", "payload", "resource_set", "predecessor_artifact_locators"]
          : ["artifact_type", "payload"]),
        expectedArtifactTypes: [...artifactTypes],
      })),
    )
  })
})
