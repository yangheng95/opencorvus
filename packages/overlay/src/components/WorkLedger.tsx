import { createWorkLedgerController } from "./work-ledger/controller"
import type { WorkLedgerProps } from "./work-ledger/model"
import { WorkLedgerView } from "./work-ledger/views"

export type { WorkLedgerProps, WorkLedgerRenamePresentation } from "./work-ledger/model"

function childRowStyle(insertionIndex: number) {
  return { "--work-row-child-insertion-index": String(insertionIndex) }
}

export function WorkLedger(props: WorkLedgerProps) {
  const controller = createWorkLedgerController(props)
  return <WorkLedgerView {...props} controller={controller} childRowStyle={childRowStyle} />
}
