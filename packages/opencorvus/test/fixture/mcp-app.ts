import { Identifier } from "../../src/id/id"
import type { MCP } from "../../src/mcp"
import { Instance } from "../../src/project/instance"
import { Message, Session } from "../../src/session"

export function binding(configDigest: string): MCP.AppToolBinding {
  const tool = {
    name: "render",
    description: "Render one exact MCP App participant",
    inputSchema: {
      type: "object" as const,
      properties: { value: { type: "string" as const } },
      required: ["value"],
      additionalProperties: false,
    },
    _meta: { ui: { resourceUri: "ui://render" } },
  }
  return {
    serverID: "render-server",
    configDigest,
    tool,
    resourceURI: "ui://render",
    withClient: async (run) =>
      run(
        {
          getServerCapabilities: () => ({ resources: {} }),
          listResources: async () => ({ resources: [] }),
          readResource: async () => ({
            contents: [
              {
                uri: "ui://render",
                mimeType: "text/html;profile=mcp-app",
                text: "<!doctype html><title>Render</title><main>Lifecycle owner</main>",
              },
            ],
          }),
        } as never,
        1_000,
      ),
  }
}

export async function assistantOccurrence() {
  const session = await Session.create({ kind: "assistant", title: "MCP App lifecycle owner" })
  const userID = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id: userID,
      sessionID: session.id,
      role: "user",
      author: "user",
      agent: "work",
      model: { providerID: "test-provider", modelID: "test-model" },
      time: { created: Date.now() },
    },
    parts: [],
  })
  const assistant = Message.Assistant.parse({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    parentID: userID,
    acceptedInputMessageIDs: [userID],
    role: "assistant",
    author: "work",
    agent: "work",
    providerID: "test-provider",
    modelID: "test-model",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  })
  await Session.persistMessage({ info: assistant, parts: [] })
  return { session, assistant }
}
