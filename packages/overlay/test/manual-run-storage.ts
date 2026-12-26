import { createManualRunReceipts } from "../src/services/automations"

export function manualRunStorage() {
  const storage = new Map<string, string>()
  const receipts = createManualRunReceipts({
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, value) },
    removeItem: key => { storage.delete(key) },
  })
  return { storage, receipts }
}
