import path from "path"
import { ConfigPaths } from "./paths"
import { Filesystem } from "@/util/filesystem"
import { Mcp } from "./schema"
import { globalConfigFile } from "./core"
import { writeGlobalMutation } from "./global-write"
import { writeProjectPatch } from "./project-write"

export async function writeMcpConfigEntry(name: string, mcpConfig: Mcp, configPath: string) {
  const patch = { mcp: { [name]: mcpConfig } }
  const target = Filesystem.resolve(configPath)
  if (target === Filesystem.resolve(globalConfigFile())) {
    await writeGlobalMutation(patch, "mcp")
  } else {
    const directory = path.dirname(path.dirname(target))
    if (ConfigPaths.projectFile(directory) !== target)
      throw new Error(`Invalid project MCP configuration path: ${configPath}`)
    const { Instance } = await import("@/project/instance")
    await Instance.provideProjectIdentity({ directory, fn: () => writeProjectPatch(patch, { literalField: "mcp" }) })
  }
  return configPath
}
