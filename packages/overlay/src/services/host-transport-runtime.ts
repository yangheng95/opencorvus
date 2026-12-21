import type { HostTransport } from "./host-transport"
import { createTauriTransport, tauriScope } from "./tauri-transport"

let instance: HostTransport | undefined

export function createHostTransport(): HostTransport {
  if (instance) return instance
  instance = createTauriTransport(tauriScope() ? "tauri" : "browser")
  return instance
}

export function getHostTransport(): HostTransport {
  return instance ?? createHostTransport()
}

export function __setHostTransportForTest(transport: HostTransport | undefined): void {
  instance = transport
}
