import { type ResolvedProcessFacadeOptions } from "./contracts.js"
import { scheduleDeadline } from "./clock.js"
import { ProcessSettlementUncertainError } from "./errors.js"

export async function awaitSettlement<T>(operation: Promise<T>, options: ResolvedProcessFacadeOptions): Promise<T> {
  let cancel = () => {}
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        cancel = scheduleDeadline(Date.now() + options.settlementTimeoutMs, () =>
          reject(new ProcessSettlementUncertainError("Process settlement exceeded its finite cleanup budget")),
        )
      }),
    ])
  } finally {
    cancel()
  }
}
