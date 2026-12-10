import { ProxyAgent, type Dispatcher } from "undici"

export type NetworkProxyTransportScope = "llmProvider" | "webResearch" | "connectivityTest"

type ManagedProxyAgent = {
  proxyUrl: string
  dispatcher: ProxyAgent
}

export class NetworkProxyTransportOwner {
  private readonly agents = new Map<NetworkProxyTransportScope, ManagedProxyAgent>()
  private readonly retiring = new Set<ProxyAgent>()
  private readonly retirementAttempts = new Map<ProxyAgent, Promise<void>>()

  constructor(
    private readonly createDispatcher: (proxyUrl: string) => ProxyAgent = (proxyUrl) => new ProxyAgent(proxyUrl),
  ) {}

  dispatcher(scope: NetworkProxyTransportScope, proxyUrl: string): Dispatcher {
    this.retryRetiringAgents()
    const current = this.agents.get(scope)
    if (current?.proxyUrl === proxyUrl) return current.dispatcher
    if (current) this.retire(current.dispatcher)
    const dispatcher = this.createDispatcher(proxyUrl)
    this.agents.set(scope, { proxyUrl, dispatcher })
    return dispatcher
  }

  async dispose(): Promise<void> {
    for (const { dispatcher } of this.agents.values()) this.retiring.add(dispatcher)
    this.agents.clear()
    const targets = [...this.retiring]
    const results = await Promise.allSettled(targets.map((dispatcher) => this.retireAttempt(dispatcher)))
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason)
    if (failures.length > 0) {
      throw new AggregateError(failures, `${failures.length} network proxy transport(s) failed to close`)
    }
  }

  private retire(dispatcher: ProxyAgent): void {
    this.retiring.add(dispatcher)
    this.startRetirement(dispatcher)
  }

  private retryRetiringAgents(): void {
    for (const dispatcher of this.retiring) this.startRetirement(dispatcher)
  }

  private startRetirement(dispatcher: ProxyAgent): void {
    void this.retireAttempt(dispatcher).catch(() => undefined)
  }

  private retireAttempt(dispatcher: ProxyAgent): Promise<void> {
    const existing = this.retirementAttempts.get(dispatcher)
    if (existing) return existing
    const attempt = Promise.resolve()
      .then(() => dispatcher.close())
      .then(() => {
        this.retiring.delete(dispatcher)
      })
      .finally(() => {
        if (this.retirementAttempts.get(dispatcher) === attempt) {
          this.retirementAttempts.delete(dispatcher)
        }
      })
    this.retirementAttempts.set(dispatcher, attempt)
    return attempt
  }
}

export function proxiedNodeFetchInit<T extends RequestInit & { dispatcher?: Dispatcher }>(
  init: T,
  proxyUrl: string,
  scope: NetworkProxyTransportScope,
  owner: NetworkProxyTransportOwner,
): T & { dispatcher: Dispatcher } {
  return {
    ...init,
    dispatcher: owner.dispatcher(scope, proxyUrl),
  }
}
