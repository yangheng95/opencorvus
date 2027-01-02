export interface BrowserRecordMutation<RecordValue, Result> {
  records: RecordValue
  value: Result
}

export interface BrowserRecord<RecordValue> {
  read(): Promise<RecordValue>
  write<Result>(
    mutate: (records: RecordValue) => BrowserRecordMutation<RecordValue, Result>,
  ): Promise<BrowserRecordMutation<RecordValue, Result>>
  close(): void
}

export function openBrowserRecord<RecordValue>(options: {
  name: string
  store: string
  key: string
  initialValue: () => RecordValue
  upgrade?: { version: number; migrate: (records: RecordValue) => RecordValue }
  onVersionChange?: () => Promise<void>
}): Promise<BrowserRecord<RecordValue>> {
  const { name, store, key, initialValue, upgrade } = options
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, upgrade?.version ?? 1)
    request.onupgradeneeded = () => {
      const abort = (error: unknown) => {
        request.transaction?.abort()
        reject(error)
      }
      try {
        const created = !request.result.objectStoreNames.contains(store)
        const objectStore = created
          ? request.result.createObjectStore(store)
          : request.transaction!.objectStore(store)
        const writeInitial = (read: () => RecordValue) => {
          try {
            const records = read()
            objectStore.put(upgrade ? upgrade.migrate(records) : records, key)
          } catch (error) {
            abort(error)
          }
        }
        if (created) {
          writeInitial(initialValue)
        } else {
          const read = objectStore.get(key)
          read.onsuccess = () =>
            writeInitial(() => (read.result === undefined ? initialValue() : read.result))
        }
      } catch (error) {
        abort(error)
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = async () => {
        try {
          // Closing first would strand writes already queued by the record owner.
          if (options.onVersionChange) await options.onVersionChange()
        } finally {
          database.close()
        }
      }
      resolve({
        read: () => readBrowserRecord(database, store, key, initialValue),
        write: (mutate) => writeBrowserRecord(database, store, key, mutate, initialValue),
        close: () => database.close(),
      })
    }
  })
}

function readBrowserRecord<RecordValue>(
  database: IDBDatabase,
  store: string,
  key: string,
  initialValue: () => RecordValue,
): Promise<RecordValue> {
  return new Promise((resolve, reject) => {
    const request = database.transaction(store).objectStore(store).get(key)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result === undefined ? initialValue() : request.result)
  })
}

function writeBrowserRecord<RecordValue, Result>(
  database: IDBDatabase,
  storeName: string,
  key: string,
  mutate: (records: RecordValue) => BrowserRecordMutation<RecordValue, Result>,
  initialValue: () => RecordValue,
): Promise<BrowserRecordMutation<RecordValue, Result>> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readwrite")
    const store = transaction.objectStore(storeName)
    const request = store.get(key)
    let outcome: BrowserRecordMutation<RecordValue, Result>
    transaction.onabort = () => reject(transaction.error ?? new DOMException("Browser storage transaction aborted", "AbortError"))
    transaction.oncomplete = () => resolve(outcome)
    request.onsuccess = () => {
      try {
        const records: RecordValue = request.result === undefined ? initialValue() : request.result
        outcome = mutate(records)
        if (outcome.records !== records || request.result === undefined) store.put(outcome.records, key)
      } catch (error) {
        transaction.abort()
        reject(error)
      }
    }
  })
}
