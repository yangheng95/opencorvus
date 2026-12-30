import { EOL } from "os"
import type { Argv } from "yargs"
import { commands } from "../command-info"
import { local } from "../interactive/i18n"
import { resolveTableOrJsonOutputFormat } from "../run-error"
import { coerceOptionalSingleChoice, serverAddress } from "./attach-options"
import { cmd } from "./cmd"

type ProjectListItem = {
  id: string
  worktree: string
  name?: string
  vcs?: string
}

function renderProjectsTable(projects: readonly ProjectListItem[]): string {
  if (projects.length === 0) {
    return local("No projects found", "未找到项目")
  }
  const idWidth = Math.max(10, ...projects.map((p) => p.id.length))
  const nameWidth = Math.max(12, ...projects.map((p) => (p.name ?? "").length))
  const lines = [
    `${local("Project ID", "项目标识").padEnd(idWidth)}  ${local("Name", "名称").padEnd(nameWidth)}  ${local("Directory", "目录")}`,
    "─".repeat(idWidth + nameWidth + 24),
  ]
  for (const project of projects) {
    lines.push(`${project.id.padEnd(idWidth)}  ${(project.name ?? "—").padEnd(nameWidth)}  ${project.worktree}`)
  }
  return lines.join(EOL)
}

export const ProjectCommand = cmd({
  ...commands.project,
  builder: (yargs: Argv) => yargs.command(ProjectListCommand).demandCommand(),
  async handler() {},
})

const ProjectListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list known projects", "列出已知项目"),
  builder: (yargs: Argv) =>
    yargs
      .option("url", {
        alias: ["attach"],
        coerce: serverAddress,
        type: "string",
        requiresArg: true,
        describe: local("base URL of a running opencorvus server", "运行中服务的地址"),
      })
      .option("format", {
        type: "string",
        requiresArg: true,
        choices: ["table", "json"] as const,
        coerce: coerceOptionalSingleChoice(["table", "json"] as const, "--format"),
        describe: local("output format (table or json)", "输出格式（table 或 json）"),
      })
      .option("json", {
        type: "boolean",
        describe: local("output projects as JSON", "以 JSON 格式输出项目列表"),
      }),
  handler: async (args) => {
    const outputFormat = resolveTableOrJsonOutputFormat({ format: args.format, json: args.json })
    let projects: ProjectListItem[]
    if (args.url) {
      const { attach } = await import("./attach")
      const server = attach({ url: args.url, dir: undefined, format: outputFormat, json: args.json })
      projects = await server.result("project list", server.client.project.list())
    } else {
      const { Project } = await import("../../project/project")
      projects = await Project.list()
    }
    if (outputFormat === "json") {
      process.stdout.write(JSON.stringify(projects, null, 2) + EOL)
      return
    }
    process.stdout.write(renderProjectsTable(projects) + EOL)
  },
})
