import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"

export async function installMcpDependentSquad(directory: string) {
  const squadDir = path.join(ExpertSquadPackageLocations.project(directory).packagesRoot, "local", "mcp-dependent")
  await mkdir(path.join(squadDir, "agents", "orchestrator"), { recursive: true })
  await mkdir(path.join(squadDir, "agents", "mcp-worker"), { recursive: true })
  await writeFile(path.join(squadDir, "README.md"), "# MCP Dependent Squad\n")
  await writeFile(path.join(squadDir, "selector.md"), "Use only for MCP diagnostic test.\n")
  await writeFile(path.join(squadDir, "agents", "orchestrator", "system.md"), "Orchestrate.\n")
  await writeFile(path.join(squadDir, "agents", "mcp-worker", "system.md"), "Work.\n")
  await writeFile(
    path.join(squadDir, ExpertSquadRegistry.MANIFEST),
    JSON.stringify(
      {
        schema_version: 2,
        namespace: "local",
        id: "mcp-dependent",
        label: "MCP Dependent",
        version: "2026.12.13.1",
        product_pillars: ["code"],
        readme: "README.md",
        selector: {
          summary: "Requires an external project MCP server.",
          selection_guidance: "Use only in diagnostic test.",
          instructions: "selector.md",
        },
        capability_sets: {},
        capability_projection: {
          scheduler: {
            base_role: "orchestrator",
            prompt: "agents/orchestrator/system.md",
            capability_refs: [
              "capability:capability_set:platform:tool-registry:orchestrator-base",
              "capability:capability_set:platform:tool-registry:scheduler-transport",
            ],
          },
          agents: {
            "mcp-worker": {
              label: "MCP Worker",
              description: "Uses external sample_ext MCP server.",
              base_role: "build",
              prompt: "agents/mcp-worker/system.md",
              capability_refs: [
                "capability:capability_set:platform:tool-registry:build-base",
                "capability:mcp_tool:project:default-mcp-registry:default%2Fmcp%2Fsample_ext%2Ftool%2Fping",
              ],
            },
          },
        },
      },
      null,
      2,
    ),
  )
  await ExpertSquadRegistry.invalidateAvailable()
}
