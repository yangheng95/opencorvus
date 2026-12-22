import { ObservationGeometrySchema } from "@/computer-use/geometry"
import { NamedError } from "@opencorvus-ai/util/error"
import { z } from "zod"
import { AttachmentStore } from "@/storage/attachment-store"
import { parsePngDimensions } from "./execution"

export const BrowserScreenshotMaterialized = z.object({
  captureId: z.string().min(1).optional(),
  navigation: z.number().int().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  geometry: ObservationGeometrySchema.optional(),
  attachmentUrl: z.string().refine(url => !!AttachmentStore.nameFromUrl(url)),
  mime: z.literal("image/png"),
  bytes: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fullPage: z.boolean(),
  url: z.string().url(),
  title: z.string(),
  sha: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  filename: z.string().min(1).optional(),
})
export type BrowserScreenshotMaterialized = z.infer<typeof BrowserScreenshotMaterialized>

export const BrowserScreenshotError = NamedError.create("BrowserScreenshotError", z.object({
  code: z.enum(["BROWSER_SCREENSHOT_METADATA_INVALID", "BROWSER_SCREENSHOT_ATTACHMENT_INVALID"]),
  message: z.string(),
}))

export function parseBrowserScreenshotMetadata(metadata: Record<string, unknown>) {
  const browser = metadata.browser
  if (!browser || typeof browser !== "object" || !Object.hasOwn(browser, "screenshot")) return
  const result = BrowserScreenshotMaterialized.safeParse(Reflect.get(browser, "screenshot"))
  if (!result.success) {
    const fields = result.error.issues.map(issue => issue.path.join(".") || "screenshot")
    throw new BrowserScreenshotError({
      code: "BROWSER_SCREENSHOT_METADATA_INVALID",
      message: `Invalid browser.screenshot fields: ${fields.join(", ")}`,
    }, { cause: result.error })
  }
  return result.data
}

/** The verified snapshot is also the byte source for consumers. Never reopen the path after verification. */
export async function resolveBrowserScreenshotAttachment(projectID: string, screenshot: BrowserScreenshotMaterialized, signal?: AbortSignal) {
  try {
    const { reference, bytes } = await AttachmentStore.readVerifiedReference({
      projectID, url: screenshot.attachmentUrl, mime: screenshot.mime, signal,
    })
    const dimensions = parsePngDimensions(bytes)
    if ((screenshot.sha !== undefined && screenshot.sha !== reference.sha) ||
        screenshot.bytes !== bytes.length || dimensions?.width !== screenshot.width || dimensions.height !== screenshot.height) {
      throw new Error("Recorded screenshot identity or dimensions disagree with stored PNG bytes")
    }
    return { reference, bytes, name: AttachmentStore.nameFromUrl(reference.url)!.name }
  } catch (cause) {
    signal?.throwIfAborted()
    throw new BrowserScreenshotError({
      code: "BROWSER_SCREENSHOT_ATTACHMENT_INVALID",
      message: `Invalid Browser Use screenshot attachment ${screenshot.attachmentUrl}`,
    }, { cause })
  }
}
