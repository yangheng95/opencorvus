import z from "zod"
import { AuthorOfficeDocumentInput } from "./document-plan"
import { AuthorOfficeSpreadsheetInput } from "./spreadsheet-plan"
import { OfficeSourceInput, CanonicalUrl } from "../office-source"
import { Profile, Digest } from "./primitives"
import { RuntimeReceiptIdentity } from "../office-runtime-base"

export const AuthorOfficeInput = z.discriminatedUnion("profile", [
  AuthorOfficeDocumentInput,
  AuthorOfficeSpreadsheetInput,
])
export const InspectOfficeInput = OfficeSourceInput.extend({ profile: Profile })
export const DeliverOfficeInput = z
  .object({
    profile: Profile,
    title: z.string().trim().min(1).max(160),
    source_url: CanonicalUrl,
    validation_receipt_url: CanonicalUrl,
    validation_receipt_sha: Digest,
  })
  .strict()
const ReviewRender = z.object({ page: z.number().int().positive(), url: CanonicalUrl, sha: Digest }).strict()
export const OfficeValidationReceiptPayload = z
  .object({
    schema_version: z.literal(1),
    profile: Profile,
    source_url: CanonicalUrl,
    source_sha: Digest,
    runtime: RuntimeReceiptIdentity,
    renderer: z
      .object({
        id: z.literal("officecli-html-browser@1"),
        version: z.string().min(1),
        playwright_version: z.string().min(1),
        node_version: z.string().min(1),
      })
      .strict(),
    resource_usage: z
      .object({
        input_bytes: z.number().int().nonnegative(),
        runtime_output_bytes: z.number().int().nonnegative(),
        render_bytes: z.number().int().nonnegative(),
        wall_clock_ms: z.number().int().positive(),
      })
      .strict(),
    renders: z.array(ReviewRender).min(1).max(40),
    preview: z.object({ url: CanonicalUrl, sha: Digest }).strict(),
  })
  .strict()
