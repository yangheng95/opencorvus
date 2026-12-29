import { EOL } from "node:os"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { local } from "./interactive/i18n"
import { commandName, commands, mcpAuthCommand, registeredCommandNames } from "./command-info"
import type { ConfigMarkdown } from "@/config/markdown"
import type { Config } from "../config/config"
import type { MCP } from "../mcp"
import type { Provider } from "../provider/provider"
import type { UI } from "./ui"
import type { AttachError } from "./cmd/attach"
import type {
  ImportDeletedSessionFencedError,
  ImportFileInvalidJsonError,
  ImportFileInvalidSnapshotError,
  ImportFileMissingError,
  ImportProjectDirectoryMismatchError,
} from "./cmd/import"
import type { InvalidNetworkOptionError } from "./network"
import { BusyError } from "@/session/message-mutations"
import { SessionDeletionFenceError } from "@/session/deletion-authority"
import { Identifier } from "../id/id"

export const CliInputError = NamedError.create(
  "CliInputError",
  z.object({
    message: z.string(),
  }),
)

/**
 * Intentional CLI flag/argument validation failure that preserves the `TypeError`
 * runtime name/prototype for JSON error contracts while allowing `FormatError`
 * to present its message directly without the unexpected-crash banner.
 */
export class CliValidationTypeError extends TypeError {
  override readonly name = "TypeError"
}

export function assertCanonicalCliSessionID(value: string, label = "sessionID"): string {
  if (!Identifier.schema("session").safeParse(value).success) {
    throw new CliValidationTypeError(
      local(`Invalid ${label}: Invalid canonical session identifier`, `无效的 ${label}：会话标识格式无效`),
    )
  }
  return value
}

type CliError = InstanceType<
  | typeof CliInputError
  | typeof AttachError
  | typeof ImportFileMissingError
  | typeof ImportFileInvalidJsonError
  | typeof ImportFileInvalidSnapshotError
  | typeof ImportProjectDirectoryMismatchError
  | typeof ImportDeletedSessionFencedError
  | typeof InvalidNetworkOptionError
  | typeof MCP.Failed
  | typeof Provider.ModelNotFoundError
  | typeof Provider.InitError
  | typeof Config.JsonError
  | typeof Config.ReadError
  | typeof Config.ConfigDirectoryTypoError
  | typeof ConfigMarkdown.FrontmatterError
  | typeof Config.InvalidError
  | typeof UI.CancelledError
>

const fullCommands = new Set(registeredCommandNames())

export function formatCliFailure(error: unknown, log?: string, available: ReadonlySet<string> = fullCommands) {
  const formatted = FormatError(error, available)
  if (formatted !== undefined) return formatted
  if (error && typeof error === "object" && "data" in error && error.data &&
      typeof error.data === "object" && "message" in error.data) {
    return String(error.data.message)
  }
  const message = error instanceof Error ? error.message : String(error)
  return log?.trim() ? local("Unexpected error. See the log at ", "发生意外错误，请查看日志 ") + log + EOL + message : message
}

export function FormatError(input: unknown, available: ReadonlySet<string> = fullCommands) {
  // yargs wraps option errors before logging starts and does not export YError.
  if (input instanceof Error && input.name === "YError") return input.message
  if (input instanceof CliValidationTypeError) return input.message
  if (input instanceof SessionDeletionFenceError) {
    return local(
      "This session is being deleted or has been deleted. A deleted session ID cannot be reused or reimported. Use a new session ID.",
      "此会话正在删除或已被删除。已删除的会话标识无法重用或重新导入，请使用新的会话标识。",
    )
  }
  if (input instanceof BusyError) {
    if (input.reason === "live_peer_standby") {
      const pidSuffixEn = input.ownerPid ? ` (PID ${input.ownerPid})` : ""
      const pidSuffixZh = input.ownerPid ? `（PID ${input.ownerPid}）` : ""
      return [
        local(
          `Session ${input.sessionID} is held in idle standby by another running OpenCorvus process${pidSuffixEn}.`,
          `会话 ${input.sessionID} 正由另一个运行中的 OpenCorvus 进程${pidSuffixZh}保持空闲待机句柄。`,
        ),
        local(
          "Stop that OpenCorvus server before mutating or importing over this session, or wait for its standby handle to close.",
          "请先停止该 OpenCorvus 服务再修改或导入覆盖此会话，或等待该待机句柄释放。",
        ),
      ].join("\n")
    }
    return [
      local(`Session ${input.sessionID} is currently running an active turn.`, `会话 ${input.sessionID} 正在执行活跃轮次。`),
      local("Wait for the turn to finish or cancel it before retrying.", "请等待该轮次完成或取消后重试。"),
    ].join("\n")
  }
  if (input instanceof Error && "code" in input && input.code === "SQLITE_BUSY") {
    return [
      `${input.message} (SQLITE_BUSY)`,
      local("Wait for other database operations to finish and try again.", "请等待其他数据库操作结束后重试。"),
      local(
        "If upgrading, first close older OpenCorvus instances using the same data directory.",
        "升级时请先关闭使用同一数据目录的旧版 OpenCorvus 实例。",
      ),
    ].join("\n")
  }
  if (input instanceof Error && "code" in input && input.code === "SQLITE_READONLY") {
    return [
      `${input.message} (SQLITE_READONLY)`,
      local(
        "`opencorvus db <query>` runs in read-only mode. Use `opencorvus db repair` or `opencorvus db reset` for database maintenance.",
        "`opencorvus db <query>` 以只读模式运行。如需维护数据库，请使用 `opencorvus db repair` 或 `opencorvus db reset`。",
      ),
    ].join("\n")
  }
  // NamedError instances and serialized errors share the same discriminant.
  if (!input || typeof input !== "object" || !("name" in input)) return
  if (input.name === "UICancelledError") return ""
  if (!("data" in input) || !input.data || typeof input.data !== "object") return
  const error = input as CliError
  if (error.name === "CliAttachError") {
    const { operation, baseUrl, status, detail } = error.data
    return [
      local(
        `${operation} failed against ${baseUrl}${status ? ` (HTTP ${status})` : ""}`,
        operation + " 请求失败 · " + baseUrl + (status ? " (HTTP " + status + ")" : ""),
      ),
      ...(detail ? [detail] : []),
      // The fetch client reports an unreachable host as a synthesized 5xx, so
      // an absent status is not the only shape a "nothing is listening" failure
      // takes. Offer the same recovery for both.
      ...((status === undefined || status >= 502) && available.has(commands.serve.command)
        ? [
            local(
              `Is a server running there? Start one with \`opencorvus serve\`, or pass --url.`,
              "请运行 opencorvus serve 启动服务，或使用 --url 指定地址。",
            ),
          ]
        : []),
      ...(status === 401
        ? [
            local(
              `Set OPENCORVUS_SERVER_PASSWORD (and OPENCORVUS_SERVER_USERNAME if it is not "opencorvus").`,
              "请设置 OPENCORVUS_SERVER_PASSWORD。用户名非 opencorvus 时还需设置 OPENCORVUS_SERVER_USERNAME。",
            ),
          ]
        : []),
    ].join("\n")
  }
  if (error.name === "MCPFailed") {
    const message = local(
      `MCP server "${error.data.name}" failed. Check its configuration.`,
      "MCP 服务器 " + error.data.name + " 连接失败。请检查配置。",
    )
    if (!available.has(commands.mcp.command)) return message
    const auth = `opencorvus ${commands.mcp.command} ${commandName(mcpAuthCommand)}`
    return local(
      message + ` Run \`${auth}\` if authentication is required.`,
      message + `需要认证时运行 ${auth}。`,
    )
  }
  if (error.name === "ProviderModelNotFoundError") {
    const { providerID, modelID, suggestions } = error.data
    const models = commandName(commands.models.command)
    return [
      local(`Model not found: ${providerID}/${modelID}`, "未找到模型 " + providerID + "/" + modelID),
      ...(Array.isArray(suggestions) && suggestions.length
        ? [local("Did you mean: ", "可能的模型：") + suggestions.join(", ")]
        : []),
      ...(available.has(models)
        ? [local(`Run \`opencorvus ${models}\` to list available models.`, `运行 opencorvus ${models} 查看可用模型。`)]
        : []),
      local("Check the provider and model names in opencorvus.jsonc.", "请检查 opencorvus.jsonc 中的服务商和模型名称。"),
    ].join("\n")
  }
  if (error.name === "ProviderInitError") {
    return local(
      `Failed to initialize provider "${error.data.providerID}". Check credentials and configuration.`,
      "服务商 " + error.data.providerID + " 初始化失败，请检查凭据和配置。",
    )
  }
  if (error.name === "ConfigJsonError") {
    return (
      local(
        "Config file at " + error.data.path + " is not valid JSON(C)",
        "配置文件 " + error.data.path + " 不是有效的 JSON(C)",
      ) + (error.data.message ? ": " + error.data.message : "")
    )
  }
  if (error.name === "ConfigReadError") {
    return (
      local("Failed to read config file at " + error.data.path, "无法读取配置文件 " + error.data.path) +
      (error.data.message ? ": " + error.data.message : "")
    )
  }
  if (error.name === "ConfigDirectoryTypoError") {
    return local(
      `Directory "${error.data.dir}" in ${error.data.path} is not valid. Rename the directory to "${error.data.suggestion}" or remove it. This is a common typo.`,
      "目录 " + error.data.dir + " 在 " + error.data.path + " 中无效，请改名为 " + error.data.suggestion + " 或移除。",
    )
  }
  if (
    error.name === "CliInputError" ||
    error.name === "ImportFileMissingError" ||
    error.name === "ImportFileInvalidJsonError" ||
    error.name === "ImportFileInvalidSnapshotError" ||
    error.name === "ImportProjectDirectoryMismatchError" ||
    error.name === "ImportDeletedSessionFencedError" ||
    error.name === "CliInvalidNetworkOptionError"
  ) {
    return error.data.message
  }
  if (error.name === "ConfigFrontmatterError") {
    return error.data.message
  }
  if (error.name === "ConfigInvalidError")
    return [
      local(
        `Configuration is invalid${error.data.path && error.data.path !== "config" ? ` at ${error.data.path}` : ""}`,
        "配置无效" + (error.data.path && error.data.path !== "config" ? " · " + error.data.path : ""),
      ) + (error.data.message ? `: ${error.data.message}` : ""),
      ...(error.data.issues?.map((issue) => "↳ " + issue.message + " " + issue.path.join(".")) ?? []),
    ].join("\n")
}
