import type { ChannelAdapter } from "./adapter"

export function conversationKey(platform: string, channel: string, thread: string) {
  return JSON.stringify([platform, channel, thread])
}

export interface SessionEntry {
  sessionId: string
  adapter: ChannelAdapter
  channel: string
  thread: string
}

export interface ChannelRuntimeOptions {
  onDiagnostic?: (message: string) => void
  port?: number
  username?: string
  password?: string
  baseUrl?: string
  directory?: string
  dataDirectory?: string
  mirrorStdout?: boolean
  mirrorChannel?: string
  visionDiffThreshold?: number
  debugToolInput?: string
  sharedMode?: boolean
  sharedFile?: string
}

export type ChannelRuntimeStartReceipt = {
  readonly channels: readonly string[]
  readonly failedChannels: readonly { readonly channel: string; readonly detail: string; readonly code?: "invalid_webhook_port" | "invalid_configuration" }[]
}

export class Generation {
  readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private readonly operations = new Set<Promise<unknown>>()

  constructor(readonly id: number) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.signal.aborted) return Promise.reject(this.signal.reason)
    // Register before user code can reenter stop().
    const operation = Promise.resolve().then(() => {
      this.signal.throwIfAborted()
      return work()
    })
    this.operations.add(operation)
    const retire = () => this.operations.delete(operation)
    operation.then(retire, retire)
    return operation
  }

  async join() {
    await Promise.allSettled(this.operations)
  }
}
