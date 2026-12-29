import {
  ArtifactSchemaLimits,
  ArtifactSearchReferenceTransportPageSchema,
} from "@opencorvus-ai/plugin/artifact-catalog"
import z from "zod"
import { TaskArtifactObservationFields } from "@/engine/task-observation-schema"
import { panelActionSchemaForAgent, PanelSurface } from "@/panel/capability"
import { EngineService } from "@/task-api"
import { ChannelId } from "@/channel/catalog"
import { nonBlankUntrimmedUnicodeString } from "@/util/unicode-schema"

export const PanelTaskArtifactPage = ArtifactSearchReferenceTransportPageSchema.extend({
  taskID: z.string().min(1),
  ...TaskArtifactObservationFields,
  page_number: z.number().int().min(1),
  next_page_number: z.number().int().min(2).nullable(),
})

export const PANEL_ARTIFACT_PAGE_INITIAL_LIMIT = ArtifactSchemaLimits.maxSearchLimit

export const PanelUIRequestContext = z
  .object({
    protocol: z.literal("panel-ui-request"),
    surface: PanelSurface,
    requestID: z.string().trim().min(1),
  })
  .strict()

export type PanelTaskBoard = Awaited<ReturnType<typeof EngineService.getBoard>>
export const PanelChannelBindingIdentity = z
  .object({
    platform: ChannelId,
    channel: nonBlankUntrimmedUnicodeString(),
    thread: nonBlankUntrimmedUnicodeString(),
  })
  .strict()
export type PanelChannelBindingIdentity = z.infer<typeof PanelChannelBindingIdentity>

export type PanelInput = z.infer<ReturnType<typeof panelActionSchemaForAgent>>
