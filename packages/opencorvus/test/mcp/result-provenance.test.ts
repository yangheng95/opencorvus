import { afterEach, describe, expect, test } from "bun:test"
import { materializeMcpToolResult } from "../../src/mcp/materialize"
import { Instance } from "../../src/project/instance"
import type { Message } from "../../src/session/message"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { resolveBrowserInteractionScreenshot } from "../../src/tool/browser-preview-capture-interaction-state"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("MCP & native Browser result provenance", () => {
  test("preserves structured fields as ordinary MCP output", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const result = {
          content: [{ type: "text" as const, text: "done" }],
          structuredContent: { computer_id: "computer-1", display_id: "display-1" },
        }
        const generic = await materializeMcpToolResult({ projectID: Instance.project.id, result })
        expect({ text: generic.text, metadata: generic.metadata }).toEqual({
          text: 'done\n\n{"computer_id":"computer-1","display_id":"display-1"}',
          metadata: { mcp_tool_result: { is_error: false } },
        })
      },
    })
  })

  test("resolves native browser_observe and browser_act screenshots in the strict promotion resolver", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const pngBytes = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1cAAAAASUVORK5CYII=",
          "base64",
        )
        const stored = await AttachmentStore.write(Instance.project.id, pngBytes, "image/png", "browser-shot.png")
        const sessionID = "ses_browser_provenance"
        const messageID = "msg_browser_provenance"
        const partID = "prt_browser_provenance"
        const url = "http://127.0.0.1:1234/"

        for (const toolName of ["browser_observe", "browser_act"] as const) {
          const messages = [
            {
              info: { id: messageID, sessionID },
              parts: [
                {
                  id: partID,
                  sessionID,
                  messageID,
                  type: "tool",
                  callID: "call_browser_provenance",
                  tool: toolName,
                  state: {
                    status: "completed",
                    metadata: {
                      browser: {
                        url,
                        screenshot: {
                          attachmentUrl: stored.url,
                          sha: stored.sha,
                          mime: "image/png",
                          bytes: pngBytes.length,
                          fullPage: false,
                          title: "App",
                          width: 1,
                          height: 1,
                          url,
                        },
                      },
                    },
                    attachments: [
                      {
                        id: "prt_file_1",
                        sessionID,
                        messageID,
                        type: "file",
                        mime: "image/png",
                        url: stored.url,
                        filename: "browser-shot.png",
                      },
                    ],
                  },
                },
              ],
            },
          ] as unknown as Message.WithParts[]

          expect(await resolveBrowserInteractionScreenshot({
            projectID: Instance.project.id, sessionID, sourceToolPartID: partID, messages,
          })).toEqual({
            messageID,
            partID,
            callID: "call_browser_provenance",
            toolRef: `capability:tool:platform:tool-registry:${toolName}`,
            attachmentUrl: stored.url,
            attachmentSha: stored.sha,
            sourceUrl: url,
            screenshotBytes: pngBytes,
          })
        }
      },
    })
  })
})
