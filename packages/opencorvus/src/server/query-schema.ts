import z from "zod"

export const HttpQueryBoolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .meta({ description: 'Strict HTTP query boolean. Accepts only "true" or "false".' })

export const HttpQueryLimit = z.coerce.number().int().min(1).max(200)
export const HttpCursorTime = z.coerce.number().int().positive()

export const HttpSessionListQuery = z
  .object({
    directory: z.string().optional().meta({ description: "Filter sessions by project directory" }),
    cursorUpdated: HttpCursorTime.optional().meta({ description: "Compound cursor updated timestamp (milliseconds since epoch)" }),
    cursorSessionID: z.string().trim().min(1).optional().meta({ description: "Compound cursor session ID" }),
    search: z.string().optional().meta({ description: "Case-insensitive text search" }),
    limit: HttpQueryLimit.optional().meta({ description: "Maximum number of sessions to return" }),
    archived: HttpQueryBoolean.optional().meta({ description: "Include archived sessions (default false)" }),
  })
  .superRefine((value, ctx) => {
    if ((value.cursorUpdated === undefined) === (value.cursorSessionID === undefined)) return
    ctx.addIssue({
      code: "custom",
      path: [value.cursorUpdated === undefined ? "cursorUpdated" : "cursorSessionID"],
      message: "cursorUpdated and cursorSessionID must be supplied together",
    })
  })
