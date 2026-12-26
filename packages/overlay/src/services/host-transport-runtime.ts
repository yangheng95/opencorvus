import type { HostTransport } from "./host-transport"
import { createTauriTransport, tauriScope, type BrowserHostOperations, type NativeHostOperations } from "./tauri-transport"

type RuntimeHost = HostTransport & Partial<Pick<NativeHostOperations, "listen">>
let instance: RuntimeHost | undefined

export function createHostTransport(
  kind?: HostTransport["kind"],
  operations?: { browser?: Partial<BrowserHostOperations>; native?: Partial<NativeHostOperations> },
): RuntimeHost {
  if (kind || operations) return createTauriTransport(kind ?? (tauriScope() ? "tauri" : "browser"), operations)
  if (instance) return instance
  instance = createTauriTransport(tauriScope() ? "tauri" : "browser")
  return instance
}

export function getHostTransport(): RuntimeHost {
  return instance ?? createHostTransport()
}

export function __setHostTransportForTest(transport: RuntimeHost | undefined): void {
  instance = transport
}
