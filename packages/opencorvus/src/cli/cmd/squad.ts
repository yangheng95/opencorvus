import { EOL } from "os"
import type { Argv } from "yargs"
import { commands } from "../command-info"
import { local } from "../interactive/i18n"
import { resolveTableOrJsonOutputFormat } from "../run-error"
import { targetOptions } from "../run-options"
import { coerceOptionalSingleChoice, serverAddress } from "./attach-options"
import { cmd } from "./cmd"
import { targetDirectory } from "./session-history"

type SquadCatalogDisplay = {
  active: {
    effective: string
    name: string
    project: string
    session_override: string | null
  }
  active_agent_projection: {
    agents: ReadonlyArray<{
      agent_id: string
      label?: string
      base_role: string
    }>
  }
}

function renderSquadTable(catalog: SquadCatalogDisplay): string {
  const lines = [
    `${local("Active squad", "当前专家团")}: ${catalog.active.effective} (${catalog.active.name})`,
    `${local("Project default", "项目默认")}: ${catalog.active.project}`,
  ]
  if (catalog.active.session_override) {
    lines.push(`${local("Session override", "会话覆盖")}: ${catalog.active.session_override}`)
  }
  const agents = catalog.active_agent_projection.agents
  if (agents.length > 0) {
    const idWidth = Math.max(12, ...agents.map((agent) => agent.agent_id.length))
    lines.push(
      "",
      `${local("Agent ID", "成员标识").padEnd(idWidth)}  ${local("Role", "角色")}`,
      "─".repeat(idWidth + 24),
    )
    for (const agent of agents) {
      lines.push(`${agent.agent_id.padEnd(idWidth)}  ${agent.label || agent.base_role}`)
    }
  }
  return lines.join(EOL)
}

export const SquadCommand = cmd({
  ...commands.squad,
  builder: (yargs: Argv) => yargs.command(SquadListCommand).demandCommand(),
  async handler() {},
})

const SquadListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list expert squads for the workspace", "列出工作区可用的专家团"),
  builder: (yargs: Argv) =>
    yargs
      .option("url", {
        alias: ["attach"],
        coerce: serverAddress,
        type: "string",
        requiresArg: true,
        describe: local("base URL of a running opencorvus server", "运行中服务的地址"),
      })
      .option("dir", targetOptions.dir)
      .option("format", {
        type: "string",
        requiresArg: true,
        choices: ["table", "json"] as const,
        coerce: coerceOptionalSingleChoice(["table", "json"] as const, "--format"),
        describe: local("output format (table or json)", "输出格式（table 或 json）"),
      })
      .option("json", {
        type: "boolean",
        describe: local("output expert squad catalog as JSON", "以 JSON 格式输出专家团目录"),
      }),
  handler: async (args) => {
    const outputFormat = resolveTableOrJsonOutputFormat({ format: args.format, json: args.json })
    let catalog: SquadCatalogDisplay
    if (args.url) {
      const { attach } = await import("./attach")
      const server = attach({ url: args.url, dir: args.dir, format: outputFormat, json: args.json })
      catalog = await server.result(
        "expert squad catalog",
        server.client.expertSquad.catalog({ directory: server.directory }),
      )
    } else {
      const { bootstrap } = await import("../bootstrap")
      const { EffectiveConfig } = await import("../../config/effective")
      const { PromptProfile } = await import("../../agent/prompt-profile")
      const { PromptProfileResolver } = await import("../../expert-squad/prompt-profile-resolver")
      const directory = targetDirectory(args.dir)
      catalog = await bootstrap(
        directory,
        async () => {
          const { projectConfig, effectiveConfig, projectDirectory } = await EffectiveConfig.catalog()
          return PromptProfileResolver.catalog({
            config: effectiveConfig,
            projectActive: PromptProfile.activeID(projectConfig),
            sessionOverride: null,
            scope: { kind: "project", directory: projectDirectory },
          })
        },
        "identity",
        { persistRegistration: false },
      )
    }
    if (outputFormat === "json") {
      process.stdout.write(JSON.stringify(catalog, null, 2) + EOL)
      return
    }
    process.stdout.write(renderSquadTable(catalog) + EOL)
  },
})
