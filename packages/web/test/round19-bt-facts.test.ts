import { expect, test } from "bun:test"
import { CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { payloadPackageSources } from "../../opencorvus/script/website-boundary/generated/expert-squad-payload.js"
import { builtInPackageSources } from "../../opencorvus/script/website-boundary/src/expert-squad/builtin/index.js"
import { ExpertSquadPackageManager } from "../../opencorvus/script/website-boundary/src/expert-squad/manager.js"
import { ExpertSquadRegistry } from "../../opencorvus/script/website-boundary/src/expert-squad/registry.js"
import { projectExpertSquadFacts } from "../src/lib/expert-squad-facts"

const { materializeExpertSquadCapabilities }: {
  materializeExpertSquadCapabilities(input: {
    manifest: ExpertSquadRegistry.Manifest
    projection: ExpertSquadRegistry.Projection
    runtime: { kind: "scheduler" } | { kind: "worker"; baseRole: ExpertSquadRegistry.AgentProjectionEntry["baseRole"] }
    context: string
  }): { expandedRefs: readonly CapabilityRef[] }
} = require("../../opencorvus/src/expert-squad/capability-grants")

test("website capability counts agree with the producer for each installable squad", async () => {
  const market = await ExpertSquadPackageManager.payloadMarket({ projectDirectory: process.cwd() })
  const byID = new Map(market.map((item) => [item.id, item]))
  for (const source of payloadPackageSources) {
    const facts = projectExpertSquadFacts(ExpertSquadRegistry.loadEmbeddedPackageDeclaration(source))
    const item = byID.get(source.id)!
    expect(facts.projectedCapabilities).toEqual({ skills: item.skillCount, tools: item.toolCount, mcp: item.mcpCount })
  }
}, 30_000)

test("embedded Research Studio counts shared platform tools once and separately tracks package ownership", () => {
  const source = builtInPackageSources.find((entry) => entry.id === "research-studio")!
  const loaded = ExpertSquadRegistry.loadEmbeddedPackageDeclaration(source)
  const facts = projectExpertSquadFacts(loaded)
  const expectedSkills = new Set<string>()
  const expectedTools = new Set<string>()
  const expectedMcp = new Set<string>()
  const addRefs = (refs: readonly CapabilityRef[]) => {
    for (const ref of refs) {
      if (ref.kind === "skill") expectedSkills.add(CapabilityRefCodec.encode(ref))
      else if (ref.kind === "tool") expectedTools.add(CapabilityRefCodec.encode(ref))
      else if (ref.kind.startsWith("mcp_")) expectedMcp.add(CapabilityRefCodec.encode(ref))
    }
  }
  addRefs(
    materializeExpertSquadCapabilities({
      manifest: loaded.manifest,
      projection: loaded.manifest.capability_projection.scheduler,
      runtime: { kind: "scheduler" },
      context: `${loaded.id}.capability_projection.scheduler`,
    }).expandedRefs,
  )
  for (const { agentID, projection, baseRole } of ExpertSquadRegistry.agentProjectionEntries(loaded.manifest)) {
    addRefs(
      materializeExpertSquadCapabilities({
        manifest: loaded.manifest,
        projection,
        runtime: { kind: "worker", baseRole },
        context: `${loaded.id}.capability_projection.agents.${agentID}`,
      }).expandedRefs,
    )
  }
  expect(facts.projectedCapabilities).toEqual({
    skills: expectedSkills.size,
    tools: expectedTools.size,
    mcp: expectedMcp.size,
  })
  expect(facts.projectedCapabilities.tools).toBeGreaterThan(facts.packageOwnedCapabilities.tools)
  expect(facts.packageOwnedCapabilities).toEqual({ skills: 1, tools: 0, mcp: 0 })
})
