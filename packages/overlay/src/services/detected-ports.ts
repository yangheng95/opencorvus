import { createSignal } from "solid-js"
import { localServerKey, type DetectedLocalServer } from "../utils/terminal-ports"

export interface DetectedPortRecord extends DetectedLocalServer {
  key: string
  directory: string
  terminalTabID: string
  terminalTitle: string
  detectedAt: number
}

type PortSource = DetectedPortRecord & { paneIndex: 0 | 1 }
const [sources, setSources] = createSignal<PortSource[]>([])

export function recordDetectedPorts(input: {
  directory: string
  terminalTabID: string
  terminalTitle: string
  paneIndex?: 0 | 1
  servers: readonly DetectedLocalServer[]
}) {
  const { terminalTabID, terminalTitle, paneIndex = 0 } = input
  const directory = input.directory.trim()
  if (!directory || !input.servers.length) return
  const detectedAt = Date.now()
  const next = new Map<string, PortSource>()
  for (const server of input.servers) {
    const key = localServerKey(server)
    next.set(key, { ...server, key, directory, terminalTabID, terminalTitle, paneIndex, detectedAt })
  }
  setSources(current => [
    ...next.values(),
    ...current.filter(item => item.terminalTabID !== terminalTabID || item.paneIndex !== paneIndex ||
      item.directory !== directory || !next.has(item.key)),
  ])
}

export function clearDetectedPortsForTerminal(terminalTabID: string, paneIndex?: 0 | 1) {
  setSources(current => current.filter(item => item.terminalTabID !== terminalTabID ||
    (paneIndex !== undefined && item.paneIndex !== paneIndex)))
}

export function dismissDetectedPort(directory: string, key: string) {
  setSources(current => current.filter(item => item.directory !== directory.trim() || item.key !== key))
}

// Keep every reporting pane so closing the most recent one reveals the other live source.
function latestPorts(matches: (item: DetectedPortRecord) => boolean): DetectedPortRecord[] {
  const latest = new Map<string, DetectedPortRecord>()
  for (const item of sources()) {
    if (matches(item) && !latest.has(item.key)) latest.set(item.key, item)
  }
  return [...latest.values()]
}

export function detectedPortsForDirectory(directory: string) {
  return latestPorts(item => item.directory === directory.trim())
}

export function detectedPortsForTerminal(terminalTabID: string) {
  return latestPorts(item => item.terminalTabID === terminalTabID)
}
