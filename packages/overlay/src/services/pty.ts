import { createSignal } from "solid-js"
import type { IconName } from "../components/ui/Icon"
import { apiJson, captureApiAuthority, type ApiAuthority } from "./api"
import type { StreamHandle } from "./host-transport"
import { getHostTransport } from "./host-transport-runtime"
import { projectScopedPath } from "./project-directory"

import type {
  TerminalProfile as TerminalProfileInfo, TerminalProfileList, Pty as PtySessionInfo,
  PtyOutputResponse as PtyOutputEvent, PtyCreateData, PtyUpdateData, PtyOutputData, PtyInputData,
} from "@opencorvus-ai/sdk"

export type { TerminalProfileInfo, TerminalProfileList, PtySessionInfo, PtyOutputEvent }
export type TerminalProfileIcon = TerminalProfileInfo["icon"]

export interface TerminalTabRuntimeState {
  status: "starting" | "running" | "disconnected" | "exited" | "error"
  directory?: string
  authority?: ApiAuthority
  title?: string
  profileID?: string
  profileIcon?: IconName
  ptyID?: string
  exitCode?: number | null
}

const [terminalTabStates, setTerminalTabStates] = createSignal<Record<string, TerminalTabRuntimeState>>({})

export { terminalTabStates }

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
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== "object") return null
    if (parsed.type === "data" && typeof parsed.data === "string") {
      return { type: "data", data: parsed.data }
    }
    if (parsed.type === "cursor" && typeof parsed.cursor === "number" && Number.isFinite(parsed.cursor)) {
      return { type: "cursor", cursor: parsed.cursor }
    }
    if (parsed.type === "exit") {
      const code = typeof parsed.code === "number" && Number.isFinite(parsed.code) ? parsed.code : 0
      const reason = typeof parsed.reason === "string" ? parsed.reason : ""
      return { type: "exit", code, reason }
    }
    return null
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

export function ownsTerminalInput(target: TerminalLaunch | undefined, active: TerminalLaunch | undefined, epoch: number) {
  return !!target && target === active && !target.exited && target.launchEpoch === epoch &&
    target.authority.revision === captureApiAuthority().revision
}

// The stream also emits an exit envelope on transport closure. Only the
// host's process-exit close code is authoritative without a status read.
export function terminalStreamOutcome(event?: { code: number; reason: string }, remoteStatus?: PtySessionInfo["status"]) {
  if (event?.code === 4405 || remoteStatus === "exited") {
    return { status: "exited" as const, exitCode: event ? resolvePtyProcessExitCode(event) : null }
  }
  return { status: "disconnected" as const, exitCode: null }
}

export function resolvePtyProcessExitCode(event: { code: number; reason: string }): number | null {
  const match = event.reason.match(/^PTY host exited with code (-?\d+)$/)
  if (event.code !== 4405 || !match) return null
  const code = Number(match[1])
  return Number.isSafeInteger(code) ? code : null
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

export async function listPtySessions(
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
