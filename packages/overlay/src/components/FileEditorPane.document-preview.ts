import type { FileEditorPaneProps } from "./FileEditorPane.review"
import { createPreviewState } from "./FileEditorPane.preview-state"
import { createPreviewNavigation } from "./FileEditorPane.preview-navigation"

export function createFileDocumentPreview(props: FileEditorPaneProps) {
  const state = createPreviewState(props)
  return createPreviewNavigation(props, state)
}
