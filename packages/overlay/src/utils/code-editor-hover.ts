export interface HoverSurfaceSnapshot {
  connected: boolean
  hiddenOrInertAncestor: boolean
  hasLayoutBox: boolean
  blockingModalOpen: boolean
  documentHidden: boolean
}

/**
 * Single eligibility predicate for CodeMirror LSP hover tooltips portaled into
 * `document.body`, preventing hidden/inactive tabs or obscured editors from
 * surfacing floating hover cards over unrelated views or modal dialogs.
 */
export function isCodeEditorHoverEligible(snapshot: HoverSurfaceSnapshot): boolean {
  return (
    snapshot.connected &&
    !snapshot.hiddenOrInertAncestor &&
    snapshot.hasLayoutBox &&
    !snapshot.blockingModalOpen &&
    !snapshot.documentHidden
  )
}
