/**
 * read_attachment tool — lets the frontend-design agent actually consume the
 * text/markdown/JSON references listed in the task's attachment manifest.
 *
 * Why this exists:
 *   Task attachments are surfaced as refs in
 *   `AttachmentStore.renderAttachmentInventory`. Text-family attachments
 *   (design tokens JSON, style-guide markdown, brand-voice docs) can be read
 *   through this tool; binary media refs remain evidence refs for tools that
 *   can actually inspect that MIME.
 *   `AttachmentStore.renderAttachmentInventory`'s textual ledger.
 *   Before this tool existed, the agent could see the URL but had no way to
 *   actually open it: `webfetch` requires http(s) and the attachment URLs
 *   are server-relative, and `read` only covers paths inside the
 *   project worktree — not the per-project attachment store.
 *
 *   Without a dedicated reader, "here's a reference, now analyze it" forced
 *   the agent to either hallucinate the contents or silently ignore them.
 */
import { tool } from "ai"
import z from "zod"
import { AttachmentStore } from "@/storage/attachment-store"
import { Log } from "@/util/log"
import { createTextFileDecoder } from "@/tool/text-file"

const log = Log.create({ service: "frontend-design-tools" })

const MAX_DECODE_BYTES = 200_000

/**
 * Read an attachment from the project's AttachmentStore.
 *
 * Accepts either a canonical reference URL (`/attachment/<projectID>/<sha>.<ext>`)
 * or the bare stored name (`<sha>.<ext>`). When the bare form is used, the
 * projectID must be provided via `projectID` so resolution stays unambiguous
 * — guessing a projectID would silently pick the wrong file if two projects
 * ever share the same sha, so we require it explicitly.
 */
export function createReadAttachmentTool(defaultProjectID: string) {
  const attachmentReadInputSchema = z.object({
    reference: z
      .string()
      .describe(
        "Either the full `/attachment/<projectID>/<sha>.<ext>` URL from the manifest " +
          "or the bare `<sha>.<ext>` name.",
      ),
    projectID: z.string().optional().describe("Required only when `reference` is a bare name (not a /attachment/… URL)."),
  })

  return {
    read_attachment: tool({
      description:
        "Read a task attachment by its URL or stored name. " +
        "Use this for text / markdown / JSON / CSS reference material listed in the task's attachment manifest — " +
        "design tokens, style guides, brand docs, etc. " +
        "Binary image / PDF / audio / video refs are rejected here unless they decode as text; use visual/runtime evidence tooling for pixel-level inspection. " +
        "The complete original bytes must be valid UTF-8 and pass text admission, including no actual NUL byte anywhere, even beyond the output budget. Literal replacement characters and backslash escapes remain original text. Returns complete characters within a 200000-source-byte prefix, omitting the initial UTF-8 BOM, with an exact undisplayed-byte count when truncated. Invalid text returns an explicit error without substituted characters.",
      inputSchema: attachmentReadInputSchema,
      execute: async ({ reference, projectID }: z.infer<typeof attachmentReadInputSchema>) => {
        let resolved: { projectID: string; name: string } | undefined
        if (reference.startsWith("/attachment/") || reference.startsWith("attachment:")) {
          resolved = AttachmentStore.nameFromUrl(reference.replace(/^attachment:/, "/attachment/"))
        } else {
          const effectiveProjectID = projectID ?? defaultProjectID
          if (!effectiveProjectID) {
            return "Error: reference is a bare name but no projectID was provided. Pass the full /attachment/<projectID>/<sha>.<ext> URL or supply projectID."
          }
          if (reference.includes("/") || reference.includes("\\")) {
            return "Error: bare attachment name must not contain path separators."
          }
          resolved = { projectID: effectiveProjectID, name: reference }
        }
        if (!resolved) return `Error: could not parse attachment reference: ${reference}`

        let bytes: Buffer
        try {
          bytes = await AttachmentStore.read(resolved.projectID, resolved.name)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          log.warn("read_attachment failed", { reference, projectID: resolved.projectID, error: msg })
          return `Error: attachment not readable (${reference}): ${msg}`
        }

        const truncated = bytes.length > MAX_DECODE_BYTES
        let decoded: string
        try {
          const decode = createTextFileDecoder(resolved.name, { ignoreBOM: false })
          decoded = decode(bytes.subarray(0, MAX_DECODE_BYTES), truncated)
          if (truncated) {
            // Validate all remaining source bytes with the same decoder, keeping
            // only the complete-character prefix for this bounded tool result.
            for (let offset = MAX_DECODE_BYTES; offset < bytes.length; offset += MAX_DECODE_BYTES) {
              decode(bytes.subarray(offset, offset + MAX_DECODE_BYTES), true)
            }
            decode()
          }
        } catch (error) {
          return `Error reading attachment: ${error instanceof Error ? error.message : String(error)}`
        }

        const bomBytes = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
        const shownBytes = Buffer.byteLength(decoded, "utf8") + bomBytes
        const suffix = truncated ? `\n\n[truncated: ${bytes.length - shownBytes} more bytes not shown]` : ""
        return decoded + suffix
      },
    }),
  }
}
