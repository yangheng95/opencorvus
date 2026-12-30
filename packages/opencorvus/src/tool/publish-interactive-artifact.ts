import { prepareInteractiveArtifact } from "@/interactive-artifact/persist"
import {
  canonicalPublishableInteractiveArtifactFromToolPayload,
  PublishableInteractiveArtifactToolPayload,
} from "@/interactive-artifact/schema"
import { PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION } from "@/prompt/fragments/interactive-artifact-guidance"
import { jsonSchema, tool as aiTool } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import z from "zod"
import { Tool } from "./tool"

const parameters = z
  .object({
    artifact: PublishableInteractiveArtifactToolPayload.describe(
      "Versioned inline content. MCP Apps come from real MCP tool UI resources; use those tools to produce them.",
    ),
  })
  .strict()

// The registry parses with Zod and the provider adapter consumes the Schema
// protocol on that same declaration. Both surfaces share one reference root.
export const PublishInteractiveArtifactParameters = Object.assign(
  parameters,
  jsonSchema<z.infer<typeof parameters>>(
    z.toJSONSchema(parameters, { target: "draft-7", io: "input", reused: "ref", cycles: "ref" }) as JSONSchema7,
    {
      validate(value) {
        const parsed = parameters.safeParse(value)
        return parsed.success ? { success: true, value: parsed.data } : { success: false, error: parsed.error }
      },
    },
  ),
)

export const PublishInteractiveArtifactTool = Tool.define("publish_interactive_artifact", {
  description: PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION,
  parameters: PublishInteractiveArtifactParameters,
  async execute(args, ctx) {
    const payload = canonicalPublishableInteractiveArtifactFromToolPayload(args.artifact)
    const artifact = await prepareInteractiveArtifact({
      requestPartID: ctx.extra?.toolPartID,
      ordinal: 0,
      signal: ctx.abort,
      sessionID: ctx.sessionID,
      messageID: ctx.messageID,
      payload,
    })
    return resultForArtifact(artifact)
  },
})

function resultForArtifact(artifact: Awaited<ReturnType<typeof prepareInteractiveArtifact>>) {
  return {
    publications: [artifact],
    title: artifact.payload.title,
    metadata: {
      artifactID: artifact.id,
      renderer: artifact.payload.renderer,
    },
    output: JSON.stringify({ artifactID: artifact.id, renderer: artifact.payload.renderer }),
    display: [
      {
        type: "interactive-artifact" as const,
        artifactID: artifact.id,
      },
    ],
  }
}

export function createPublishInteractiveArtifactAiTool() {
  return aiTool({
    description: PUBLISH_INTERACTIVE_ARTIFACT_DESCRIPTION,
    inputSchema: PublishInteractiveArtifactParameters,
    execute: async (args, options) => {
      const meta = (options as { opencorvus?: Record<string, unknown> } | undefined)?.opencorvus
      const sessionID = typeof meta?.sessionID === "string" ? meta.sessionID : ""
      const messageID = typeof meta?.messageID === "string" ? meta.messageID : ""
      const requestPartID = meta?.toolPartID
      if (!sessionID || !messageID || typeof requestPartID !== "string") {
        throw new Error("publish_interactive_artifact requires real SessionLoop message ownership")
      }
      const payload = canonicalPublishableInteractiveArtifactFromToolPayload(args.artifact)
      return resultForArtifact(
        await prepareInteractiveArtifact({
          sessionID,
          messageID,
          payload,
          requestPartID,
          ordinal: 0,
          signal: options.abortSignal,
        }),
      )
    },
  })
}
