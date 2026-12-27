import { adapt, deadline, type Serve, type Server } from "./http"
import type { IncomingMessage, MessageHandler } from "../adapter"

export type Admit = (message: IncomingMessage, onAccepted?: () => void) => Promise<Response | undefined>
type ListenerOptions = Omit<Parameters<Serve>[0], "fetch"> & {
  fetch: (request: Request, admit: Admit) => Response | Promise<Response>
}

function unavailable() {
  return new Response("Channel admission unavailable", { status: 503 })
}

function permanentRejection(error: unknown): Response | undefined {
  if (error && typeof error === "object" && "name" in error) {
    const name = (error as { name?: unknown }).name
    if (name === "ChannelIngressPayloadConflictError") {
      return Response.json(
        { error: "Channel ingress payload conflict", code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT" },
        { status: 409 },
      )
    }
    if (name === "ChannelIngressValidationError") {
      return Response.json(
        { error: "Channel ingress validation failed", code: "CHANNEL_INGRESS_VALIDATION_ERROR" },
        { status: 400 },
      )
    }
  }
  return undefined
}

export class ListenerOwner {
  private server?: Server
  private closing?: Promise<void>
  private owner?: { signal?: AbortSignal }
  private readonly serve: Serve

  constructor(serve?: Serve) {
    this.serve = adapt(serve)
  }

  requestSignal() {
    return deadline(30_000, this.owner?.signal)
  }

  start(options: ListenerOptions, signal?: AbortSignal, handler?: MessageHandler) {
    if (this.server) {
      if (!this.owner) throw new Error("Listener cleanup pending")
      return this.server
    }
    const owner = { signal }
    const current = () => this.owner === owner && !signal?.aborted
    const admit: Admit = async (message, onAccepted) => {
      if (!current() || !handler) return unavailable()
      try {
        await handler(message)
        // Durable acceptance survives teardown. Reply destinations belong only
        // to the generation that admitted the message.
        if (current()) onAccepted?.()
      } catch (error) {
        return permanentRejection(error) ?? unavailable()
      }
    }
    this.server = this.serve({
      ...options,
      fetch: (request) => (current() ? options.fetch(request, admit) : unavailable()),
    })
    this.owner = owner
    return this.server
  }

  stop(): Promise<void> {
    this.owner = undefined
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
}
