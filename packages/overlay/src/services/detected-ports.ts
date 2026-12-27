import { createSignal } from "solid-js"
import { projectDirectoryKey } from "../utils/project-directory"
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
const paneEpochs = new Map<string, number>()
const dismissedPaneEpochs = new Map<string, Map<string, number>>()

function paneKey(terminalTabID: string, paneIndex: 0 | 1): string {
  return `${terminalTabID}:${paneIndex}`
}

function dismissKey(directory: string, key: string): string {
  return `${projectDirectoryKey(directory)}\0${key}`
}

function currentPaneEpoch(id: string): number {
  return paneEpochs.get(id) ?? 0
}

export function bumpDetectedPortPaneEpoch(terminalTabID: string, paneIndex: 0 | 1 = 0): void {
  const id = paneKey(terminalTabID, paneIndex)
  paneEpochs.set(id, currentPaneEpoch(id) + 1)
}

export function releaseDetectedPortPaneState(terminalTabID: string): void {
  const keys = [paneKey(terminalTabID, 0), paneKey(terminalTabID, 1)]
  for (const id of keys) paneEpochs.delete(id)
  for (const [dKey, map] of dismissedPaneEpochs.entries()) {
    for (const id of keys) map.delete(id)
    if (map.size === 0) dismissedPaneEpochs.delete(dKey)
  }
}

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
  const pKey = paneKey(terminalTabID, paneIndex)
  const epoch = currentPaneEpoch(pKey)
  const next = new Map<string, PortSource>()
  for (const server of input.servers) {
    const key = localServerKey(server)
    const dKey = dismissKey(directory, key)
    const paneMap = dismissedPaneEpochs.get(dKey)
    const dismissedEpoch = paneMap?.get(pKey)
    if (dismissedEpoch !== undefined && epoch <= dismissedEpoch) continue
    if (paneMap) {
      paneMap.delete(pKey)
      if (paneMap.size === 0) dismissedPaneEpochs.delete(dKey)
    }
    next.set(key, { ...server, key, directory, terminalTabID, terminalTitle, paneIndex, detectedAt })
  }
  if (next.size === 0) return
  setSources(current => [
    ...next.values(),
    ...current.filter(item => item.terminalTabID !== terminalTabID || item.paneIndex !== paneIndex ||
      projectDirectoryKey(item.directory) !== projectDirectoryKey(directory) || !next.has(item.key)),
  ])
}

export function clearDetectedPortsForTerminal(terminalTabID: string, paneIndex?: 0 | 1) {
  setSources(current => current.filter(item => item.terminalTabID !== terminalTabID ||
    (paneIndex !== undefined && item.paneIndex !== paneIndex)))
}

export function dismissDetectedPort(directory: string, key: string) {
  const trimmed = directory.trim()
  if (!trimmed) return
  const dirKey = projectDirectoryKey(trimmed)
  const dKey = dismissKey(trimmed, key)
  const matchingPanes = sources()
    .filter(item => projectDirectoryKey(item.directory) === dirKey && item.key === key)
    .map(item => paneKey(item.terminalTabID, item.paneIndex))
  if (matchingPanes.length > 0) {
    let paneMap = dismissedPaneEpochs.get(dKey)
    if (!paneMap) {
      paneMap = new Map<string, number>()
      dismissedPaneEpochs.set(dKey, paneMap)
    }
    for (const pKey of matchingPanes) paneMap.set(pKey, currentPaneEpoch(pKey))
  }
  setSources(current => current.filter(item => projectDirectoryKey(item.directory) !== dirKey || item.key !== key))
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
  const dirKey = projectDirectoryKey(directory.trim())
  return latestPorts(item => projectDirectoryKey(item.directory) === dirKey)
}

export function detectedPortsForTerminal(terminalTabID: string) {
  return latestPorts(item => item.terminalTabID === terminalTabID)
}
