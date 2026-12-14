import { findNextInlineBase64DataUrl, inlineBase64DataUrlSnippet } from "@/util/inline-base64"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import type { Message } from "./message"
import type { PartData, ToolRequestPartData } from "./session.sql"

export class InlineBase64InPartError extends Error {
  constructor(public readonly partID: string, snippet: string) {
    super(
      `Part ${partID} contains an inline base64 data URL. Store the bytes through AttachmentStore.write ` +
        `and use the returned attachment URL. ${snippet}`,
    )
    this.name = "InlineBase64InPartError"
  }
}

function assertPartDataHasNoInlineBase64(partID: string, data: unknown) {
  const span = findNextInlineBase64DataUrl(JSON.stringify(data))
  if (span) throw new InlineBase64InPartError(partID, inlineBase64DataUrlSnippet(span))
}

export function assertOrdinaryPartStorable(
  partID: string,
  data: PartData | Record<string, unknown>,
  owner: Pick<Message.Info, "role" | "author">,
) {
  // Literal source is input. Everything surrounding it, including metadata,
  // still has to use stored references for binary data.
  if (owner.role === "user" && owner.author === "user" && UserInputProvenance.isUserTextPart(data)) {
    const { text: _literal, ...fields } = data
    assertPartDataHasNoInlineBase64(partID, fields)
    return
  }
  assertPartDataHasNoInlineBase64(partID, data)
}

export function assertToolFactsStorable(partID: string, request: ToolRequestPartData, outcome?: unknown) {
  // Execution, recovery and permission receipts compare the exact input.
  // Source code in an argument can itself contain a data URL literal.
  const { input: _input, ...fields } = request
  assertPartDataHasNoInlineBase64(partID, [fields, outcome])
}
