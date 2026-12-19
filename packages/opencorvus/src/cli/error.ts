import type { ConfigMarkdown } from "@/config/markdown"
import type { Config } from "../config/config"
import type { MCP } from "../mcp"
import type { Provider } from "../provider/provider"
import type { UI } from "./ui"
import type { AttachError } from "./cmd/attach"

type CliError = InstanceType<
  | typeof AttachError
  | typeof MCP.Failed
  | typeof Provider.ModelNotFoundError
  | typeof Provider.InitError
  | typeof Config.JsonError
  | typeof Config.ConfigDirectoryTypoError
  | typeof ConfigMarkdown.FrontmatterError
  | typeof Config.InvalidError
  | typeof UI.CancelledError
>

export function FormatError(input: unknown) {
  // yargs wraps option errors before logging starts and does not export YError.
  if (input instanceof Error && input.name === "YError") return input.message
  if (input instanceof Error && "code" in input && input.code === "SQLITE_BUSY") {
    return [
      `${input.message} (SQLITE_BUSY)`,
      "Wait for other database operations to finish and try again.",
      "If upgrading, first close older OpenCorvus instances using the same data directory.",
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
      `${operation} failed against ${baseUrl}${status ? ` (HTTP ${status})` : ""}`,
      ...(detail ? [detail] : []),
      // The fetch client reports an unreachable host as a synthesized 5xx, so
      // an absent status is not the only shape a "nothing is listening" failure
      // takes. Offer the same recovery for both.
      ...(status === undefined || status >= 502
        ? [`Is a server running there? Start one with \`opencorvus serve\`, or pass --url.`]
        : []),
      ...(status === 401
        ? [`Set OPENCORVUS_SERVER_PASSWORD (and OPENCORVUS_SERVER_USERNAME if it is not "opencorvus").`]
        : []),
    ].join("\n")
  }
  if (error.name === "MCPFailed")
    return `MCP server "${error.data.name}" failed. Check its configuration and run \`opencorvus mcp auth\` if authentication is required.`
  if (error.name === "ProviderModelNotFoundError") {
    const { providerID, modelID, suggestions } = error.data
    return [
      `Model not found: ${providerID}/${modelID}`,
      ...(Array.isArray(suggestions) && suggestions.length ? ["Did you mean: " + suggestions.join(", ")] : []),
      `Try: \`opencorvus models\` to list available models`,
      `Or check your config (opencorvus.jsonc) provider/model names`,
    ].join("\n")
  }
  if (error.name === "ProviderInitError") {
    return `Failed to initialize provider "${error.data.providerID}". Check credentials and configuration.`
  }
  if (error.name === "ConfigJsonError") {
    return (
      `Config file at ${error.data.path} is not valid JSON(C)` + (error.data.message ? `: ${error.data.message}` : "")
    )
  }
  if (error.name === "ConfigDirectoryTypoError") {
    return `Directory "${error.data.dir}" in ${error.data.path} is not valid. Rename the directory to "${error.data.suggestion}" or remove it. This is a common typo.`
  }
  if (error.name === "ConfigFrontmatterError") {
    return error.data.message
  }
  if (error.name === "ConfigInvalidError")
    return [
      `Configuration is invalid${error.data.path && error.data.path !== "config" ? ` at ${error.data.path}` : ""}` +
        (error.data.message ? `: ${error.data.message}` : ""),
      ...(error.data.issues?.map((issue) => "↳ " + issue.message + " " + issue.path.join(".")) ?? []),
    ].join("\n")
}
