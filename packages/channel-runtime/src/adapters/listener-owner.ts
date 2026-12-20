import { adapt, deadline, type Serve, type Server } from "./http"
import type { IncomingMessage, MessageHandler } from "../adapter"

export class ListenerOwner {
  private server?: Server
  private closing?: Promise<void>
  private accepting = false
  private signal?: AbortSignal
  private readonly serve: Serve

  constructor(serve?: Serve) {
    this.serve = adapt(serve)
  }

  requestSignal() {
    return deadline(30_000, this.signal)
  }

  start(options: Parameters<Serve>[0], signal?: AbortSignal) {
    if (this.server) {
      if (!this.accepting) throw new Error("Listener cleanup pending")
      return this.server
    }
    this.signal = signal
    this.server = this.serve(options)
    this.accepting = true
    return this.server
  }

  stop(): Promise<void> {
    this.accepting = false
    if (this.closing) return this.closing
    const server = this.server
    if (!server) return Promise.resolve()
    this.closing = Promise.resolve()
      .then(() => server.stop(true))
      .then(() => {
        this.server = undefined
      })
      .finally(() => {
        this.closing = undefined
      })
    return this.closing
  }

  async admit(handler: MessageHandler | undefined, message: IncomingMessage): Promise<Response | undefined> {
    if (this.accepting && !this.signal?.aborted && handler) {
      try {
        await handler(message)
        return
      } catch {
        // The provider retries the immutable occurrence. Never expose the request or provider credentials.
      }
    }
    return new Response("Channel admission unavailable", { status: 503 })
  }
}
