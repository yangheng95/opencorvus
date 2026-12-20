import { abortableSleep } from "./http"

export class PollFailure extends Error {
  constructor(readonly response: Response) {
    super("Channel polling failed: " + response.status)
  }
}

export class PollRetry {
  private failures = 0
  constructor(
    private signal: AbortSignal,
    private random = Math.random,
    private sleep = abortableSleep,
  ) {}
  reset() {
    this.failures = 0
  }
  async wait(error?: unknown) {
    if (this.signal.aborted) return
    let minimum = 0
    if (error instanceof PollFailure) {
      const { status, headers, body } = error.response
      await body?.cancel().catch(() => {})
      if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) throw error
      const hint = headers.get("retry-after")
      if (hint) minimum = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now() || 0
    }
    const ceiling = Math.min(60000, 1000 * 2 ** Math.min(6, this.failures++))
    await this.sleep(Math.min(60000, Math.max(minimum, Math.round(ceiling * (0.5 + this.random() / 2)))), this.signal)
  }
}
