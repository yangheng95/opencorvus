import { Database as SQLite } from "bun:sqlite"
import { spyOn } from "bun:test"
import { Database } from "@/storage/db"

/** Run one peer action between real reads on the primary connection. */
export function beforeQuery(fragment: string, action: () => void) {
  const client = Database.Client().$client
  const prepare = client.prepare.bind(client)
  let written = false
  return spyOn(client, "prepare").mockImplementation((query, ...args) => {
    if (!written && query.includes(fragment)) {
      written = true
      action()
    }
    return prepare(query, ...args)
  })
}

export function commitBeforeQuery(fragment: string, write: (peer: SQLite) => void) {
  return beforeQuery(fragment, () => {
    const peer = new SQLite(Database.Path(), { readwrite: true })
    try {
      peer.transaction(() => write(peer))()
    } finally {
      peer.close()
    }
  })
}
