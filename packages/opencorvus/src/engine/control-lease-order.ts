/** Match SQLite's ORDER BY time_activated DESC, id DESC (BINARY collation). */
export function isLaterLease(time: number, id: string, priorTime: number, priorID: string): boolean {
  return time > priorTime || (time === priorTime && Buffer.compare(Buffer.from(id), Buffer.from(priorID)) > 0)
}
