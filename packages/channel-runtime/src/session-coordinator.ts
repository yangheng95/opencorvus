export class SessionCoordinator<TSession extends { sessionId: string }> {
  private sessions = new Map<string, TSession>()
  private sessionIndex = new Map<string, Set<string>>()

  get(threadKey: string) {
    return this.sessions.get(threadKey)
  }

  bind(threadKey: string, session: TSession) {
    const previous = this.sessions.get(threadKey)
    if (previous && previous.sessionId !== session.sessionId) {
      const previousKeys = this.sessionIndex.get(previous.sessionId)
      if (previousKeys) {
        previousKeys.delete(threadKey)
        if (previousKeys.size === 0) this.sessionIndex.delete(previous.sessionId)
      }
    }
    if (!previous && this.sessions.size >= 512) {
      const oldest = this.sessions.keys().next().value!
      const id = this.sessions.get(oldest)!.sessionId
      this.sessions.delete(oldest)
      const index = this.sessionIndex.get(id)!
      index.delete(oldest)
      if (!index.size) this.sessionIndex.delete(id)
    }
    this.sessions.set(threadKey, session)
    const keys = this.sessionIndex.get(session.sessionId) ?? new Set<string>()
    keys.add(threadKey)
    this.sessionIndex.set(session.sessionId, keys)
  }

  findSession(sessionId: string) {
    const keys = this.sessionIndex.get(sessionId)
    if (!keys || keys.size === 0) return undefined
    for (const key of keys) {
      const session = this.sessions.get(key)
      if (session && session.sessionId === sessionId) return session
    }
    return undefined
  }

  findSessions(sessionId: string) {
    const keys = this.sessionIndex.get(sessionId)
    if (!keys || keys.size === 0) return []
    const out: TSession[] = []
    for (const key of keys) {
      const session = this.sessions.get(key)
      if (session && session.sessionId === sessionId) out.push(session)
    }
    return out
  }

  release(sessionId: string) {
    const keys = this.sessionIndex.get(sessionId)
    if (keys) {
      for (const key of keys) {
        if (this.sessions.get(key)?.sessionId === sessionId) {
          this.sessions.delete(key)
        }
      }
      this.sessionIndex.delete(sessionId)
    }
  }

  clear() {
    this.sessions.clear()
    this.sessionIndex.clear()
  }
}
