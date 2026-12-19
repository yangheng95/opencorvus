import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { Tool } from "./tool"
import DESCRIPTION from "./websearch.txt"
import {
  DEFAULT_WEB_SEARCH_RESULT_COUNT,
  renderWebSearchResults,
  WebSearchService,
  webSearchSources,
} from "./websearch-service"

export const WebSearchTool = Tool.define("websearch", async () => {
  return {
    description: DESCRIPTION,
    parameters: z.object({
      query: z.string().describe("Web search query"),
      numResults: numericInput(z.number().int().min(1).max(50)).optional().describe("Result count (1-50, default 8)"),
    }),
    async execute(params, ctx) {

      const response = await WebSearchService.search({
        executionAuthority: Tool.requireExecutionAuthority(ctx),
        query: params.query,
        numResults: params.numResults ?? DEFAULT_WEB_SEARCH_RESULT_COUNT,
        signal: ctx.abort,
      })

      return {
        output: renderWebSearchResults(response),
        title: `Web search: ${params.query}`,
        metadata: {
          provider: response.provider,
          mcpResult: response.mcpResult,
          resultCount: response.results.length,
        },
        sources: webSearchSources(response.results),
      }
    },
  }
})
