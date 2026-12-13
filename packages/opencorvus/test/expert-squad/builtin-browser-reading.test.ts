import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { materializeExpertSquadCapabilities } from "@/expert-squad/capability-grants"
import { BROWSER_USE_TOOL_IDS } from "@/browser-use/protocol"

const repository = path.resolve(import.meta.dir, "../../../..")

test.each([
  "expert-squads/builtin/dynamic/expert-squad.jsonc",
  "expert-squads/builtin/frontend-replica/expert-squad.jsonc",
  "expert-squads/builtin/frontend-innovate/expert-squad.jsonc",
  "expert-squads/builtin/review-debug/expert-squad.jsonc",
  "packages/opencorvus/src/expert-squad/builtin/base/expert-squad.jsonc",
  "packages/opencorvus/src/expert-squad/builtin/advanced/expert-squad.jsonc",
])("materializes all 4 native Browser Use tools for declared Browser roles in %s", async (relative) => {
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
  const browserRoles = roles.filter((entry) => entry.grants.builtInToolIDs.includes("browser_observe"))
  expect(browserRoles.length).toBeGreaterThan(0)
  for (const entry of browserRoles) {
    for (const toolID of BROWSER_USE_TOOL_IDS) {
      expect(entry.grants.builtInToolIDs).toContain(toolID)
    }
  }
})
