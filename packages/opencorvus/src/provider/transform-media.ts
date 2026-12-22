import type { ProviderModel } from "./model-schema"
import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"

export type ToolResultAttachmentTransport =
  | {
      contentType: "image-data"
      adapter: "native"
    }
  | {
      contentType: "file-data"
      adapter: "openai-responses"
    }
  | {
      contentType: "unsupported"
      reason: string
    }

const NATIVE_TOOL_RESULT_MEDIA_ADAPTERS = new Set([
  "@ai-sdk/amazon-bedrock",
  "@ai-sdk/anthropic",
  "@ai-sdk/gateway",
  "@ai-sdk/google",
  "@ai-sdk/google-vertex",
  "@ai-sdk/google-vertex/anthropic",
  "@ai-sdk/openai",
  "@openrouter/ai-sdk-provider",
])

const VERIFIED_OPENAI_COMPATIBLE_TOOL_IMAGE_HOSTS = new Set(["api.deepseek.com"])

function isVerifiedOpenAICompatibleToolImageEndpoint(url: unknown): boolean {
  if (typeof url !== "string") return false
  const trimmed = url.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      VERIFIED_OPENAI_COMPATIBLE_TOOL_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
    )
  } catch {
    return false
  }
}

export function supportsOpenAICompatibleMultiPartToolImages(
  model: Pick<ProviderModel, "providerID" | "api">,
  resolvedBaseURL?: unknown,
): boolean {
  if (model.api.npm !== "@ai-sdk/openai-compatible") return false
  if (model.providerID !== "deepseek") return false
  return isVerifiedOpenAICompatibleToolImageEndpoint(resolvedBaseURL ?? model.api.url)
}

const OPENAI_RESPONSES_FILE_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/csv",
  "text/tsv",
  "text/x-iif",
  "application/x-iif",
  "application/vnd.google-apps.spreadsheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "application/rtf",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.apple.pages",
  "application/vnd.google-apps.document",
  "application/vnd.apple.iwork",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint",
  "application/vnd.apple.keynote",
  "application/vnd.google-apps.presentation",
  "application/javascript",
  "application/typescript",
  "text/xml",
  "text/x-shellscript",
  "text/x-rst",
  "text/x-makefile",
  "text/x-lisp",
  "text/x-asm",
  "text/vbscript",
  "text/css",
  "message/rfc822",
  "application/x-sql",
  "application/x-scala",
  "application/x-rust",
  "application/x-powershell",
  "text/x-diff",
  "text/x-patch",
  "application/x-patch",
  "text/plain",
  "text/markdown",
  "text/x-java",
  "text/x-script.python",
  "text/x-python",
  "text/x-c",
  "text/x-c++",
  "text/x-golang",
  "text/html",
  "text/x-php",
  "application/x-php",
  "application/x-httpd-php",
  "application/x-httpd-php-source",
  "text/x-ruby",
  "text/x-sh",
  "text/x-bash",
  "application/x-bash",
  "text/x-zsh",
  "text/x-tex",
  "text/x-csharp",
  "application/json",
  "text/x-typescript",
  "text/javascript",
  "text/x-go",
  "text/x-rust",
  "text/x-scala",
  "text/x-kotlin",
  "text/x-swift",
  "text/x-lua",
  "text/x-r",
  "text/x-julia",
  "text/x-perl",
  "text/x-objectivec",
  "text/x-objectivec++",
  "text/x-erlang",
  "text/x-elixir",
  "text/x-haskell",
  "text/x-clojure",
  "text/x-groovy",
  "text/x-dart",
  "text/x-awk",
  "application/x-awk",
  "text/jsx",
  "text/tsx",
  "text/x-handlebars",
  "text/x-mustache",
  "text/x-ejs",
  "text/x-jinja2",
  "text/x-liquid",
  "text/x-erb",
  "text/x-twig",
  "text/x-pug",
  "text/x-jade",
  "text/x-tmpl",
  "text/x-cmake",
  "text/x-dockerfile",
  "text/x-gradle",
  "text/x-ini",
  "text/x-properties",
  "text/x-protobuf",
  "application/x-protobuf",
  "text/x-sql",
  "text/x-sass",
  "text/x-scss",
  "text/x-less",
  "text/x-hcl",
  "text/x-terraform",
  "application/x-terraform",
  "text/x-toml",
  "application/x-toml",
  "application/graphql",
  "application/x-graphql",
  "text/x-graphql",
  "application/x-ndjson",
  "application/json5",
  "application/x-json5",
  "text/x-yaml",
  "application/toml",
  "application/x-yaml",
  "application/yaml",
  "text/x-astro",
  "text/srt",
  "application/x-subrip",
  "text/x-subrip",
  "text/vtt",
  "text/x-vcard",
  "text/calendar",
])

/**
 * Identifies the one typed AI SDK (Artificial Intelligence Software
 * Development Kit) content part that the configured provider adapter can
 * preserve for a tool-result attachment.
 *
 * Images keep their dedicated `image-data` semantics and model capability
 * check. Files use `file-data` only on the exact OpenAI Responses route and
 * for MIME (Multipurpose Internet Mail Extensions) types accepted by the
 * OpenAI file-input contract. Generic OpenAI-compatible, Anthropic,
 * Bedrock, Gateway, and OpenRouter adapters are deliberately not inferred
 * from package or model names.
 */
export function toolResultAttachmentTransport(model: ProviderModel, mime: string): ToolResultAttachmentTransport {
  const modality = mediaInputModality(mime)
  if (modality === "image") {
    if (!model.capabilities.input.image) {
      return {
        contentType: "unsupported",
        reason: `model ${model.id} does not declare image input capability`,
      }
    }

    if (
      NATIVE_TOOL_RESULT_MEDIA_ADAPTERS.has(model.api.npm) ||
      supportsOpenAICompatibleMultiPartToolImages(model)
    ) {
      return {
        contentType: "image-data",
        adapter: "native",
      }
    }

    return {
      contentType: "unsupported",
      reason: `provider adapter ${model.api.npm} has no verified typed image tool-result transport`,
    }
  }

  const normalizedMime = baseMediaType(mime)
  if (
    model.providerID === "openai" &&
    model.api.npm === "@ai-sdk/openai" &&
    OPENAI_RESPONSES_FILE_MIMES.has(normalizedMime)
  ) {
    return {
      contentType: "file-data",
      adapter: "openai-responses",
    }
  }

  return {
    contentType: "unsupported",
    reason: `provider ${model.providerID} adapter ${model.api.npm} has no verified file-data transport for MIME ${mime}`,
  }
}
