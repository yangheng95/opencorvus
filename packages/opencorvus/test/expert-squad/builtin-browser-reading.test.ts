import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { materializeExpertSquadCapabilities } from "@/expert-squad/capability-grants"

const repository = path.resolve(import.meta.dir, "../../../..")
const textRef = "default/mcp/browser/tool/get_text"
const observeRef = "default/mcp/browser/tool/observe"

test.each([
  "expert-squads/builtin/dynamic/expert-squad.jsonc",
  "expert-squads/builtin/frontend-replica/expert-squad.jsonc",
  "expert-squads/builtin/frontend-innovate/expert-squad.jsonc",
  "expert-squads/builtin/review-debug/expert-squad.jsonc",
  "packages/opencorvus/src/expert-squad/builtin/base/expert-squad.jsonc",
  "packages/opencorvus/src/expert-squad/builtin/advanced/expert-squad.jsonc",
])("materializes full text reading for the declared Browser roles in %s", async (relative) => {
  const file = path.join(repository, relative)
  const manifest = ExpertSquadRegistry.parseManifestText(await fs.readFile(file, "utf8"), file)
  const roles = [
    {
      role: "scheduler",
      grants: materializeExpertSquadCapabilities({
        manifest,
        projection: manifest.capability_projection.scheduler,
        runtime: { kind: "scheduler" },
        context: `${manifest.id}.scheduler`,
      }),
    },
    ...ExpertSquadRegistry.agentProjectionEntries(manifest).map((entry) => ({
      role: entry.agentID,
      grants: materializeExpertSquadCapabilities({
        manifest,
        projection: entry.projection,
        runtime: { kind: "worker", baseRole: entry.baseRole },
        context: `${manifest.id}.${entry.agentID}`,
      }),
    })),
  ]
  const browserRoles = roles.filter((entry) => entry.grants.defaultMcpToolRefs.includes(observeRef))
  expect(browserRoles.length).toBeGreaterThan(0)
  for (const entry of browserRoles) {
    expect({ role: entry.role, textRef: entry.grants.defaultMcpToolRefs.find((ref) => ref === textRef) })
      .toEqual({ role: entry.role, textRef })
  }
})
