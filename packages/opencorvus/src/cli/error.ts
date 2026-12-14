import { ConfigMarkdown } from "@/config/markdown"
import { Config } from "../config/config"
import { MCP } from "../mcp"
import { Provider } from "../provider/provider"
import { UI } from "./ui"
import { AttachError } from "./cmd/attach"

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
  if (AttachError.isInstance(input)) {
    const { operation, baseUrl, status, detail } = input.data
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
  if (MCP.Failed.isInstance(input))
    return `MCP server "${input.data.name}" failed. Note, opencorvus does not support MCP authentication yet.`
  if (Provider.ModelNotFoundError.isInstance(input)) {
    const { providerID, modelID, suggestions } = input.data
    return [
      `Model not found: ${providerID}/${modelID}`,
      ...(Array.isArray(suggestions) && suggestions.length ? ["Did you mean: " + suggestions.join(", ")] : []),
      `Try: \`opencorvus models\` to list available models`,
      `Or check your config (opencorvus.jsonc) provider/model names`,
    ].join("\n")
  }
  if (Provider.InitError.isInstance(input)) {
    return `Failed to initialize provider "${input.data.providerID}". Check credentials and configuration.`
  }
  if (Config.JsonError.isInstance(input)) {
    return (
      `Config file at ${input.data.path} is not valid JSON(C)` + (input.data.message ? `: ${input.data.message}` : "")
    )
  }
  if (Config.ConfigDirectoryTypoError.isInstance(input)) {
    return `Directory "${input.data.dir}" in ${input.data.path} is not valid. Rename the directory to "${input.data.suggestion}" or remove it. This is a common typo.`
  }
  if (ConfigMarkdown.FrontmatterError.isInstance(input)) {
    return input.data.message
  }
  if (Config.InvalidError.isInstance(input))
    return [
      `Configuration is invalid${input.data.path && input.data.path !== "config" ? ` at ${input.data.path}` : ""}` +
        (input.data.message ? `: ${input.data.message}` : ""),
      ...(input.data.issues?.map((issue) => "↳ " + issue.message + " " + issue.path.join(".")) ?? []),
    ].join("\n")

  if (UI.CancelledError.isInstance(input)) return ""
}
