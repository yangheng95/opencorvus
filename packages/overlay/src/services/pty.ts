import { PtyOutputStreamEvent, type PtyOutputStreamEvent as PtyOutputEvent, type PtyStreamEnd } from "@opencorvus-ai/transport-protocol"
import { createSignal } from "solid-js"
import type { IconName } from "../components/ui/Icon"
import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import type { StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import { projectScopedPath } from "./project-directory"

import type {
  TerminalProfile as TerminalProfileInfo, TerminalProfileList, Pty as PtySessionInfo,
  PtyCreateData, PtyUpdateData, PtyOutputData, PtyInputData,
} from "@opencorvus-ai/sdk"

export type { TerminalProfileInfo, TerminalProfileList, PtySessionInfo, PtyOutputEvent }
export type TerminalProfileIcon = TerminalProfileInfo["icon"]

export type TerminalIntent =
  | { kind: "create" }
  | { kind: "attach"; ptyID: string }
  | { kind: "reconnect"; launch: TerminalLaunch }

export type TerminalOutputRange = Omit<Extract<PtyOutputEvent, { type: "cursor" }>, "type"> & { ptyID: string }

export function terminalOutputRange(ptyID: string, event: Extract<PtyOutputEvent, { type: "cursor" }>): TerminalOutputRange {
  return { ptyID, cursor: event.cursor, from: event.from, truncated: event.truncated }
}

export async function resolveTerminalIntent(intent: TerminalIntent, directory: string, authority: ApiAuthority) {
  if (intent.kind === "create") return intent
  const ptyID = intent.kind === "attach" ? intent.ptyID : intent.launch.ptyID
  const result = await lookupTerminalSession(directory, ptyID, authority)
  return { ...result, ptyID }
}

export interface TerminalTabRuntimeState {
  outputRange?: TerminalOutputRange
  status: "starting" | "running" | "disconnected" | "missing" | "exited" | "error"
  directory?: string
  authority?: ApiAuthority
  title?: string
  profileID?: string
  profileIcon?: IconName
  ptyID?: string
  exitCode?: number | null
}

const [terminalTabStates, setTerminalTabStates] = createSignal<Record<string, TerminalTabRuntimeState>>({})
export type PaneCommand = Readonly<{
  tabID: string
  paneIndex: number
  command: string
  blockID?: string
  commandIdentified?: boolean
}>
const [terminalPaneActiveCommands, setTerminalPaneActiveCommands] = createSignal<Record<string, PaneCommand>>({})
const [terminalPaneTitles, setTerminalPaneTitles] = createSignal<Record<string, string>>({})

function terminalPaneKey(tabID: string, paneIndex: number): string {
  return `${tabID}:${paneIndex}`
}

export function terminalPaneTitle(tabID: string, paneIndex: number): string | undefined {
  return terminalPaneTitles()[terminalPaneKey(tabID, paneIndex)]
}

export function setTerminalPaneTitle(tabID: string, paneIndex: number, title: string | undefined): void {
  const key = terminalPaneKey(tabID, paneIndex)
  const trimmed = title?.trim() || ""
  setTerminalPaneTitles((current) => {
    if (!trimmed) {
      if (!Object.hasOwn(current, key)) return current
      const next = { ...current }
      delete next[key]
      return next
    }
    if (current[key] === trimmed) return current
    return { ...current, [key]: trimmed }
  })
}

export function clearTerminalPaneTitles(tabID: string): void {
  const prefix = `${tabID}:`
  setTerminalPaneTitles((current) => {
    let changed = false
    const next = { ...current }
    for (const key of Object.keys(current)) {
      if (key.startsWith(prefix)) {
        delete next[key]
        changed = true
      }
    }
    return changed ? next : current
  })
}

export function terminalTabState(tabID: string): TerminalTabRuntimeState | undefined {
  return terminalTabStates()[tabID]
}

export function setTerminalTabState(tabID: string, state: TerminalTabRuntimeState): void {
  setTerminalTabStates((current) => ({ ...current, [tabID]: state }))
}

export function clearTerminalTabState(tabID: string): void {
  setTerminalTabStates((current) => {
    if (!Object.hasOwn(current, tabID)) return current
    const next = { ...current }
    delete next[tabID]
    return next
  })
  clearTerminalPaneTitles(tabID)
}

export function setTerminalPaneActiveCommand(
  tabID: string,
  paneIndex: number,
  command: string | undefined,
  blockID?: string,
  commandIdentified?: boolean,
): void {
  const key = terminalPaneKey(tabID, paneIndex)
  const trimmed = command?.trim() || ""
  setTerminalPaneActiveCommands((current) => {
    if (!trimmed) {
      if (!Object.hasOwn(current, key)) return current
      const next = { ...current }
      delete next[key]
      return next
    }
    const existing = current[key]
    if (existing?.command === trimmed && existing.blockID === blockID && existing.commandIdentified === commandIdentified) {
      return current
    }
    return {
      ...current,
      [key]: { tabID, paneIndex, command: trimmed, blockID, ...(commandIdentified !== undefined ? { commandIdentified } : {}) },
    }
  })
}

export function terminalPaneActiveCommand(tabID: string, paneIndex: number): string | undefined {
  return terminalPaneActiveCommands()[terminalPaneKey(tabID, paneIndex)]?.command
}

export function terminalCommandSnapshot(tabID: string, paneIndex?: number): readonly PaneCommand[] {
  return Object.values(terminalPaneActiveCommands()).filter(item =>
    item.tabID === tabID && (paneIndex === undefined || item.paneIndex === paneIndex))
}

export function terminalTabActiveCommands(tabID: string): string[] {
  return terminalCommandSnapshot(tabID).map(item => item.command)
}

export function clearTerminalTabActiveCommands(tabID: string): void {
  setTerminalPaneActiveCommands(current => {
    const next = { ...current }
    for (const [key, item] of Object.entries(current)) if (item.tabID === tabID) delete next[key]
    return next
  })
}

export function shouldConfirmTerminalClose(activeCommands: readonly string[]): boolean {
  return activeCommands.some(command => command.trim().length > 0)
}

export function ownsTerminalCommands(tabID: string, snapshot: readonly PaneCommand[], paneIndex?: number): boolean {
  const current = terminalCommandSnapshot(tabID, paneIndex)
  return current.length === snapshot.length && current.every((item, index) => item === snapshot[index])
}

export function observeTerminalCommand(
  tabID: string, paneIndex: number, status: TerminalTabRuntimeState["status"] | "idle",
  latest?: { status: string; command: string; id?: string; commandIdentified?: boolean },
) {
  // Reconnecting replays output from an empty tracker. An empty replay says
  // nothing about the previous command's completion.
  if (status === "missing" || status === "exited" || status === "idle") {
    setTerminalPaneActiveCommand(tabID, paneIndex, undefined)
  } else if (status === "running" && latest) {
    setTerminalPaneActiveCommand(
      tabID,
      paneIndex,
      latest.status === "running" ? latest.command : undefined,
      latest.id,
      latest.commandIdentified,
    )
  }
}

export function runningTerminalTabCount(): number {
  let count = 0
  for (const state of Object.values(terminalTabStates())) {
    if (state.status === "running" || state.status === "starting" || state.status === "disconnected") count += 1
  }
  return count
}

export function terminalProfileIconName(icon?: TerminalProfileIcon): IconName {
  if (icon === "powershell") return "terminal-powershell"
  if (icon === "bash") return "terminal-bash"
  return "terminal"
}

/**
 * Resolve `@xterm/xterm` `windowsPty` options from the bound PTY host identity (R6-04).
 * Modern Windows ConPTY (>= 21376) keeps reflow enabled while preventing xterm from
 * pulling scrollback rows back down into the active viewport on expand, where ConPTY's
 * post-resize viewport repaint would otherwise overwrite them.
 */
export function resolveTerminalWindowsPty(input: {
  command?: string
  cwd?: string
  profileIcon?: TerminalProfileIcon
}): { backend?: "conpty" | "winpty"; buildNumber?: number } {
  const command = (input.command ?? "").trim()
  const cwd = (input.cwd ?? "").trim()
  const isWindowsHost =
    input.profileIcon === "powershell" ||
    input.profileIcon === "command-prompt" ||
    /^[a-zA-Z]:[\\/]/.test(cwd) ||
    /\.(?:exe|cmd|bat)$/i.test(command)
  return isWindowsHost ? { backend: "conpty", buildNumber: 22621 } : {}
}

export function quoteDirectoryForShell(directoryPath: string, icon?: TerminalProfileIcon): string {
  if (icon === "command-prompt") {
    return `cd /d "${directoryPath.replaceAll('"', '""')}"`
  }
  if (icon === "powershell") {
    return `Set-Location -LiteralPath '${directoryPath.replaceAll("'", "''")}'`
  }
  return `cd '${directoryPath.replaceAll("'", "'\\''")}'`
}

export function parsePtyOutputEvent(raw: string): PtyOutputEvent | null {
  try {
    return PtyOutputStreamEvent.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

export interface TerminalLaunch {
  ptyID: string
  directory: string
  authority: ApiAuthority
  launchEpoch: number
  exited: boolean
}

/** Keep ownership of the existing output across a lookup, retiring the old stream's epoch. */
export function retainedTerminalState(
  launch: TerminalLaunch | undefined,
  generation: number,
  outcome: "checking" | "confirmed_missing" | "read_failed" | "exited",
) {
  const status = outcome === "checking" ? "starting" : outcome === "confirmed_missing" ? "missing"
    : outcome === "read_failed" ? (launch ? "disconnected" : "error") : "exited"
  return {
    status,
    owner: launch && { ...launch, launchEpoch: generation, exited: status === "missing" || status === "exited" },
  } as const
}

export function terminalOutputOwner(active: TerminalLaunch | undefined, epoch: number, directory: string) {
  if (active && active.launchEpoch === epoch && active.directory === directory &&
      active.authority.revision === captureApiAuthority().revision) return active
}

export function ownsTerminalInput(target: TerminalLaunch | undefined, active: TerminalLaunch | undefined, epoch: number) {
  return !!target && target === active && !target.exited && target.launchEpoch === epoch &&
    target.authority.revision === captureApiAuthority().revision
}

export function terminalStreamOutcome(event?: PtyStreamEnd, remoteStatus?: PtySessionInfo["status"]) {
  if (event?.type === "exit" || remoteStatus === "exited") {
    return { status: "exited" as const, exitCode: event?.type === "exit" ? event.exitCode : null }
  }
  return { status: "disconnected" as const, exitCode: null }
}

export async function loadTerminalProfiles(
  directory: string,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<TerminalProfileList> {
  const authority = options?.authority ?? captureApiAuthority()
  return (await apiJson(projectScopedPath("terminal/profiles", directory), {
    authority,
    signal: options?.signal,
  })) as TerminalProfileList
}

async function listPtySessions(
  directory: string,
  options?: { authority?: ApiAuthority; signal?: AbortSignal },
): Promise<PtySessionInfo[]> {
  const authority = options?.authority ?? captureApiAuthority()
  return (await apiJson(projectScopedPath("pty", directory), {
    authority,
    signal: options?.signal,
  })) as PtySessionInfo[]
}

type PtyRequest = { directory: string; authority?: ApiAuthority; signal?: AbortSignal }
type PtySessionRequest = PtyRequest & PtyUpdateData["path"]
type PtyUpdate = NonNullable<PtyUpdateData["body"]>

export async function createPtySession(
  input: PtyRequest & Pick<PtyCreateData["body"], "profileID" | "title">,
): Promise<PtySessionInfo> {
  const authority = input.authority ?? captureApiAuthority()
  return (await apiJson(projectScopedPath("pty", input.directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      profileID: input.profileID,
      cwd: input.directory,
      ...(input.title ? { title: input.title } : {}),
    }),
    signal: input.signal,
  })) as PtySessionInfo
}

export async function resizePtySession(input: PtySessionRequest & NonNullable<PtyUpdate["size"]>): Promise<PtySessionInfo> {
  const authority = input.authority ?? captureApiAuthority()
  const cols = Math.max(1, Math.min(500, Math.round(input.cols)))
  const rows = Math.max(1, Math.min(200, Math.round(input.rows)))
  return (await apiJson(projectScopedPath(`pty/${encodeURIComponent(input.ptyID)}`, input.directory), {
    authority,
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ size: { cols, rows } }),
    signal: input.signal,
  })) as PtySessionInfo
}

export async function renamePtySession(input: PtySessionRequest & Required<Pick<PtyUpdate, "title">>): Promise<PtySessionInfo> {
  const authority = input.authority ?? captureApiAuthority()
  const title = input.title.trim()
  if (!title) throw new Error("Terminal title must not be empty")
  return (await apiJson(projectScopedPath(`pty/${encodeURIComponent(input.ptyID)}`, input.directory), {
    authority,
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
    signal: input.signal,
  })) as PtySessionInfo
}

export async function writePtyInput(input: PtySessionRequest & PtyInputData["body"]): Promise<boolean> {
  const authority = input.authority ?? captureApiAuthority()
  return (await apiJson(projectScopedPath(`pty/${encodeURIComponent(input.ptyID)}/input`, input.directory), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: input.data }),
    signal: input.signal,
  })) as boolean
}

export async function removePtySession(input: PtySessionRequest): Promise<boolean> {
  const authority = input.authority ?? captureApiAuthority()
  return (await apiJson(projectScopedPath(`pty/${encodeURIComponent(input.ptyID)}`, input.directory), {
    authority,
    method: "DELETE",
    signal: input.signal,
  })) as boolean
}

export function openPtyOutputStream(input: PtySessionRequest & Pick<NonNullable<PtyOutputData["query"]>, "cursor"> & {
  onOpen?: () => void
  onEvent: (event: PtyOutputEvent) => void
  onError?: (error: Error) => void
  onClose?: (reason: string) => void
}): StreamHandle {
  const authority = input.authority ?? captureApiAuthority()
  return getHostTransport().openStream(
    {
      authority,
      path: `pty/${encodeURIComponent(input.ptyID)}/output`,
      query: {
        directory: input.directory,
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
      },
    },
    {
      onOpen: input.onOpen,
      onEvent: (raw) => {
        const event = parsePtyOutputEvent(raw)
        if (event) input.onEvent(event)
      },
      onError: input.onError,
      onClose: (reason) => input.onClose?.(reason),
    },
  )
}

export async function lookupTerminalSession(directory: string, ptyID: string, authority: ApiAuthority) {
  try {
    const rows = await listPtySessions(directory, { authority })
    const session = rows.find(row => row.id === ptyID)
    if (!session) return { kind: "confirmed_missing" as const }
    if (session.status === "exited") return { kind: "exited" as const, session }
    return { kind: "found" as const, session }
  } catch (error) {
    return { kind: "read_failed" as const, error }
  }
}

export type TerminalOperation = "resize" | "terminate" | "rename" | "copy" | "paste"

export async function terminalReceipt<T>(operation: TerminalOperation, run: () => Promise<T>) {
  try {
    const value = await run()
    if (value === false) throw new Error("Terminal operation was declined")
    return { operation, status: "accepted" as const, value }
  } catch (error) {
    return { operation, status: "failed" as const, error }
  }
}
