import { type FrontendDesignMode } from "../schema"
import { renderVisualHtmlSkeletonScreenshotForValidation } from "./capture"

export type FrontendSnapshotContext = {
  artifactRoot: string
  artifactRootRelative?: string
  workspaceRoot: string
  mode: FrontendDesignMode
  processIdentity: Readonly<{ taskID: string; cwd: string }>
  renderScreenshot: typeof renderVisualHtmlSkeletonScreenshotForValidation
}
