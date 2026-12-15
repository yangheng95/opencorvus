/**
 * read_attachment tool — lets the frontend-design agent actually consume the
 * text/markdown/JSON references listed in the task's attachment manifest.
 *
 * Task attachment manifests supply canonical refs. This reader returns a
 * source-byte-bounded text prefix while validating the complete original;
 * binary media refs retain their dedicated evidence and inspection tools.
 */
import { tool } from "ai"
import z from "zod"
import { AttachmentStore } from "@/storage/attachment-store"
import { Log } from "@/util/log"
import { createTextFileDecoder } from "@/tool/text-file"
import { detectTextBOM } from "@opencorvus-ai/util/text-decoding"

const log = Log.create({ service: "frontend-design-tools" })

const MAX_DECODE_BYTES = 200_000

/** Both canonical URLs and stored names belong to the executing design project. */
export function createReadAttachmentTool(projectID: string) {
  const attachmentReadInputSchema = z.object({
    reference: z
      .string()
      .describe(
        "Either the full `/attachment/<projectID>/<sha>.<ext>` URL from the manifest " +
          "or the bare `<sha>.<ext>` name.",
      ),
  })

  return {
    read_attachment: tool({
      description:
        "Read a task attachment in this project by its URL or stored name. " +
        "Use this for text / markdown / JSON / CSS reference material listed in the task's attachment manifest — " +
        "design tokens, style guides, brand docs, etc. " +
        "Binary image / PDF / audio / video refs are rejected here unless they decode as text; use visual/runtime evidence tooling for pixel-level inspection. " +
        "An explicit UTF-8 or UTF-16LE/BE byte-order mark selects the encoding; unmarked sources require strict UTF-8. Complete original bytes must pass text admission, including no actual U+0000 character even beyond the output budget. UTF-16 padding, literal replacement characters and backslash escapes remain original text. Returns complete characters within a 200000-source-byte prefix, omitting the initial byte-order mark, with an exact undisplayed-source-byte count. Invalid text returns an explicit error without substituted characters or encoding guesses.",
      inputSchema: attachmentReadInputSchema,
      execute: async ({ reference }: z.infer<typeof attachmentReadInputSchema>) => {
        const located = AttachmentStore.nameFromUrl(reference)
        if (located && located.projectID !== projectID) {
          return `Error: attachment belongs to project ${located.projectID}, expected ${projectID}.`
        }
        const name = located?.name ?? reference
        if (!name || /[/\\]/.test(name)) return `Error: could not parse attachment reference: ${reference}`

        let bytes: Buffer
        try {
          bytes = await AttachmentStore.read(projectID, name)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          log.warn("read_attachment failed", { reference, projectID, error: msg })
          return `Error: attachment not readable (${reference}): ${msg}`
        }

        const truncated = bytes.length > MAX_DECODE_BYTES
        let decoded: string
        try {
          const decode = createTextFileDecoder(name, { ignoreBOM: false })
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

        const bom = detectTextBOM(bytes)
        const textBytes = bom?.encoding === "utf-16le" || bom?.encoding === "utf-16be"
          ? decoded.length * 2
          : Buffer.byteLength(decoded, "utf8")
        const shownBytes = textBytes + (bom?.byteLength ?? 0)
        const suffix = truncated ? `\n\n[truncated: ${bytes.length - shownBytes} more bytes not shown]` : ""
        return decoded + suffix
      },
    }),
  }
}
