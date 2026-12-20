import { requireRuntimePackage } from "@/runtime/package-require"
import { z } from "zod"
import {
  FrontendDesignDraftSchema,
  type VisualValidationEvidence,
  type FrontendDesignMode,
  FrontendDesignModeSchema,
} from "../schema"

export const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
export type FrontendDesignDraft = z.infer<typeof FrontendDesignDraftSchema>
export type FrontendDesignDraftState = Partial<FrontendDesignDraft>
export type VisualEvidenceCaptureMode = VisualValidationEvidence["capture_mode"]
export type VisualEvidenceValidationDiagnostic = {
  code: string
  message: string
}
export type VisualEvidenceValidationResult =
  | { ok: true }
  | {
      ok: false
      diagnostic: VisualEvidenceValidationDiagnostic
    }

export interface FrontendDesignCollector {
  mode: FrontendDesignMode
  draft: FrontendDesignDraftState
  semantic_error?: string
}

export function emptyCollector(mode: FrontendDesignMode): FrontendDesignCollector {
  return { mode, draft: {} }
}

export type RenderedEntrypointScreenshotHashResult =
  | {
      ok: true
      sha256: string
      viewport: { width: number; height: number }
      captureMode: VisualEvidenceCaptureMode
    }
  | {
      ok: false
      diagnostic: VisualEvidenceValidationDiagnostic
    }

export const FrontendCaptureMaterializerInput = z
  .object({
    mode: FrontendDesignModeSchema,
    artifactRoot: z.string().min(1),
    artifactRootRelative: z.string().min(1).optional(),
    workspaceRoot: z.string().min(1),
    taskID: z.string().min(1),
  })
  .strict()
