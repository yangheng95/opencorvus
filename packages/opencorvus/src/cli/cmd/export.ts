import { ExitCode } from "../exit"
import { local, t } from "../interactive/i18n"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { ZodError } from "zod"
import { targetOptions } from "./run"
import { coerceOutputPath } from "../output/result"
import { assertCanonicalCliSessionID } from "../error"
import { cmd } from "./cmd"
import { UI } from "../ui"
import { EOL } from "os"

export async function sessionForExport(sessionID: string) {
  const { getActiveProjectSession } = await import("../../server/active-project-session")
  const { NotFoundError } = await import("../../storage/db")
  try {
    return await getActiveProjectSession(sessionID)
  } catch (error) {
    if (NotFoundError.isInstance(error)) UI.error(error.data.message)
    else if (error instanceof ZodError) UI.error(error.issues.map((issue) => issue.message).join(EOL))
    else throw error
    process.exitCode = ExitCode.FAILURE
  }
}

const EXPORT_FORMATS = ["json", "text", "md"] as const
type ExportFormat = (typeof EXPORT_FORMATS)[number]

function coerceExportFormat(raw: unknown): ExportFormat {
  if (Array.isArray(raw)) {
    throw new TypeError(local("--format may only be specified once", "--format 只能指定一次"))
  }
  if (typeof raw !== "string" || !EXPORT_FORMATS.includes(raw as ExportFormat)) {
    throw new TypeError(
      local(
        `Invalid --format value: must be one of ${EXPORT_FORMATS.join(", ")}`,
        `无效的 --format 值：必须为 ${EXPORT_FORMATS.join("、")} 之一`,
      ),
    )
  }
  return raw as ExportFormat
}

export const ExportCommand = cmd({
  ...commands.export,
  builder: (yargs: Argv) =>
    yargs.positional("sessionID", { describe: t("exportID"), type: "string" }).options({
      ...targetOptions,
      format: {
        type: "string",
        requiresArg: true,
        choices: EXPORT_FORMATS,
        default: "json" as const,
        coerce: coerceExportFormat,
        describe: local("export format", "导出格式"),
      },
      output: {
        type: "string",
        requiresArg: true,
        alias: "o",
        coerce: coerceOutputPath,
        describe: local("destination file", "目标文件"),
      },
    })
    .check((args) => {
      if (args.sessionID !== undefined) {
        assertCanonicalCliSessionID(args.sessionID, "sessionID")
      }
      return true
    }),
  handler: async (args) => {
    const { withTarget } = await import("../execution/target")
    const { pickSession, requireInteractiveTerminal } = await import("../execution/session")
    const { exportSession } = await import("../execution/export")
    if (!args.sessionID) {
      requireInteractiveTerminal(
        local(
          "Export requires a session ID in non-interactive mode. Usage: opencorvus export <sessionID>",
          "非交互模式下导出必须提供会话标识。用法：opencorvus export <sessionID>",
        ),
      )
    }
    await withTarget(
      args,
      async (target) => {
        const sessionID = args.sessionID ?? (await pickSession(target))?.id
        if (!sessionID) throw new UI.CancelledError()
        const text = await exportSession(target, sessionID, args.format, args.output)
        if (!args.output) process.stdout.write(text)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})
