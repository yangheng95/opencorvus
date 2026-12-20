import { loadFileEntries } from "../services/file-workbench"
import { Show } from "solid-js"
import { ContextMenu } from "./ui/ContextMenu"
import { type CustomContainerComponentProps } from "virtua/solid"
import { apiJson } from "../services/api"
import { currentUIScale } from "../utils/layout-tokens"
import {
  FILE_EXPLORER_ROW_HEIGHT_PX, type ExplorerOperationScope, type ExplorerSearchEntry, SEARCH_LIMIT,
} from "./FileExplorerPanel.contract"

export function ExplorerVirtualWindow(props: CustomContainerComponentProps) {
  const setRef = (node: HTMLDivElement) => {
    if (typeof props.ref === "function") props.ref(node)
  }
  return (
    <div ref={setRef} class="file-explorer-virtual-window" style={props.style}>
      {props.children}
    </div>
  )
}

export function scaledExplorerRowHeight(): number {
  return FILE_EXPLORER_ROW_HEIGHT_PX * currentUIScale()
}

export function dragHasFiles(event: DragEvent): boolean {
  const transfer = event.dataTransfer
  if (!transfer) return false
  if (transfer.files.length > 0) return true
  return Array.from(transfer.items ?? []).some((item) => item.kind === "file")
}

export function dataTransferFiles(dataTransfer: DataTransfer | null): File[] {
  return Array.from(dataTransfer?.files ?? [])
}

export function FileExplorerContextMenuItem(props: {
  dataUi: string
  label: string
  detail?: string
  tone?: "neutral" | "danger"
  disabled?: boolean
  onSelect: () => void
}) {
  return (
    <ContextMenu.Item
      class="file-explorer-menu-item"
      data-ui={props.dataUi}
      data-tone={props.tone ?? "neutral"}
      title={props.detail ? `${props.label} - ${props.detail}` : props.label}
      aria-label={props.label}
      disabled={props.disabled}
      onSelect={props.onSelect}
    >
      <span class="file-explorer-menu-item-label">{props.label}</span>
      <Show when={props.detail}>
        <span class="file-explorer-menu-item-detail">{props.detail}</span>
      </Show>
    </ContextMenu.Item>
  )
}

export async function searchExplorerEntries(query: string, scope: ExplorerOperationScope, signal: AbortSignal): Promise<ExplorerSearchEntry[]> {
  const directory = scope.directory.trim()
  if (!directory) throw new Error("searchExplorerEntries: directory is required")
  const params = new URLSearchParams({
    query,
    limit: String(SEARCH_LIMIT + 1),
    directory,
  })
  const paths = await apiJson<string[]>(`find/file?${params.toString()}`, { authority: scope.authority, signal })
  return loadFileEntries(paths.map((path) => path.replace(/\/$/, "")), scope, signal)
}
