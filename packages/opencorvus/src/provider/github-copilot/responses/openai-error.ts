// Upstream source: anomalyco/opencode packages/core/src/github-copilot/responses/openai-error.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
import { createJsonErrorResponseHandler } from "@ai-sdk/provider-utils"
import { defaultOpenAICompatibleErrorStructure } from "../openai-compatible-error"

export const openaiFailedResponseHandler = createJsonErrorResponseHandler(defaultOpenAICompatibleErrorStructure)
