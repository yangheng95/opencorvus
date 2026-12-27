import { lazy } from "solid-js"

// CodeMirror and its Lezer grammars are only needed once a file is actually
// open. This pane stays mounted to keep its state, so the editor itself is what
// loads on demand.
export const CodeEditor = lazy(async () => ({ default: (await import("./ui/CodeEditor")).CodeEditor }))
export const PdfPreview = lazy(async () => ({ default: (await import("./PdfPreview")).PdfPreview }))
export const WorkspaceHtmlPreview = lazy(async () => ({ default: (await import("./WorkspaceHtmlPreview")).WorkspaceHtmlPreview }))
export const WorkspaceTablePreview = lazy(async () => ({ default: (await import("./WorkspaceTablePreview")).WorkspaceTablePreview }))
export const TreeArtifact = lazy(async () => ({ default: (await import("./interactive-artifact/TreeArtifact")).TreeArtifact }))
export const NotebookArtifact = lazy(async () => ({ default: (await import("./interactive-artifact/NotebookArtifact")).NotebookArtifact }))
