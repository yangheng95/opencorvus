import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { type FileNode, type FileOperationScope } from "../services/file-workbench"
import {
  classifyProjectPathInput, isWindowsPath, normalizeProjectFilePath, parentProjectPath,
} from "../utils/server-path"
import { t } from "../utils/i18n"
import { type ExplorerSelection, type ExplorerRow } from "./FileExplorerPanel.contract"

export function createExplorerPaths(directory: () => string) {
  function normalizeExplorerPath(path: string): string {
    return normalizeProjectFilePath(path, directory())
  }

  function validateTransferDestination(path: string, scope: FileOperationScope): string | undefined {
    if (classifyProjectPathInput(path, scope.directory) === "rooted") return t("explorer.destination_relative_required")
  }

  function validateEntryName(name: string, scope: FileOperationScope): string | undefined {
    switch (classifyEntryBasename(name, isWindowsPath(scope.directory))) {
      case "empty":
      case "path":
        return t("explorer.entry_name_only")
      case "windows-invalid":
        return t("explorer.entry_name_windows_invalid")
      case "windows-reserved":
        return t("explorer.entry_name_windows_reserved")
      case "valid":
        return
    }
  }

  function joinExplorerPath(parent: string, child: string): string {
    const normalizedParent = normalizeExplorerPath(parent)
    const normalizedChild = normalizeExplorerPath(child)
    return [normalizedParent, normalizedChild].filter(Boolean).join("/")
  }

  function parentPath(path: string): string {
    return parentProjectPath(path, directory())
  }

  function parentDirectoryPaths(path: string): string[] {
    const ancestors: string[] = []
    for (let current = parentPath(path); current; current = parentPath(current)) {
      ancestors.unshift(current)
    }
    return ["", ...ancestors]
  }

  function fileName(path: string): string {
    const parts = normalizeExplorerPath(path).split("/").filter(Boolean)
    return parts.at(-1) || path
  }

  function copyNameSuggestion(path: string): string {
    const name = fileName(path)
    const extensionStart = name.lastIndexOf(".")
    if (extensionStart > 0 && extensionStart < name.length - 1) {
      return `${name.slice(0, extensionStart)}-copy${name.slice(extensionStart)}`
    }
    return `${name}-copy`
  }

  function dirname(path: string): string {
    return parentPath(path)
  }

  function isPathOrDescendant(path: string, root: string): boolean {
    const normalizedPath = normalizeExplorerPath(path)
    const normalizedRoot = normalizeExplorerPath(root)
    if (!normalizedRoot) return normalizedPath.length > 0
    return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`)
  }

  function replacePathPrefix(path: string, previousPath: string, nextPath: string): string {
    const normalizedPath = normalizeExplorerPath(path)
    const normalizedPrevious = normalizeExplorerPath(previousPath)
    const normalizedNext = normalizeExplorerPath(nextPath)
    if (normalizedPath === normalizedPrevious) return normalizedNext
    const suffix = normalizedPath.slice(normalizedPrevious.length).replace(/^\/+/, "")
    return joinExplorerPath(normalizedNext, suffix)
  }

  function selectionFromNode(node: FileNode): ExplorerSelection {
    return {
      path: normalizeExplorerPath(node.path),
      name: node.name,
      type: node.type,
      entryKind: node.entryKind,
      entryIdentity: node.entryIdentity,
      source: "listing",
    }
  }

  function selectionFromRow(row: ExplorerRow): ExplorerSelection {
    if (row.kind === "node") return selectionFromNode(row.node)
    return { ...selectionFromNode(row.entry), source: "search" }
  }

  return {
    normalizeExplorerPath, validateTransferDestination, validateEntryName, joinExplorerPath, parentPath,
    parentDirectoryPaths, fileName, copyNameSuggestion, dirname, isPathOrDescendant, replacePathPrefix,
    selectionFromNode, selectionFromRow,
  }
}
