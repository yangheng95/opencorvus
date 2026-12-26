import { decodeNativeResult, type NativeCommand, type NativeResult } from "@opencorvus-ai/transport-protocol"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../../src/services/host-transport"

export function nativeReceipt(handle: (command: NativeCommand) => unknown): HostTransport["native"] {
  return async <C extends NativeCommand>(command: C): Promise<NativeResult<C>> =>
    decodeNativeResult(command.kind, await handle(command))
}

export function fixtureRequest(
  respond: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>,
): HostTransport["request"] {
  function request<T>(input: TransportRequest): Promise<TransportResponse<T>>
  async function request(input: TransportRequest): Promise<TransportResponse> {
    return respond(input)
  }
  return request
}

export function browserHost(overrides: Partial<HostTransport> = {}): HostTransport {
  return {
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request(input) { throw new Error("Unexpected request " + input.path) },
    async native(command) { throw new Error("Unexpected command " + command.kind) },
    openStream(input) { throw new Error("Unexpected stream " + input.path) },
    ...overrides,
  }
}
