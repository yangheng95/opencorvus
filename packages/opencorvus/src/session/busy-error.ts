export type BusyErrorReason = "active" | "live_peer_standby"

export class BusyError extends Error {
  readonly reason: BusyErrorReason
  readonly ownerPid?: number

  constructor(
    public readonly sessionID: string,
    options?: {
      reason?: BusyErrorReason
      ownerPid?: number
    },
  ) {
    const reason = options?.reason ?? "active"
    const ownerPid = options?.ownerPid
    super(
      reason === "live_peer_standby"
        ? `Session ${sessionID} is held in idle standby by another live OpenCorvus process${ownerPid ? ` (PID ${ownerPid})` : ""}`
        : `Session ${sessionID} is busy`,
    )
    this.reason = reason
    this.ownerPid = ownerPid
  }
}
