import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import type { ChannelAdapter } from "./adapter"
import { conversationKey, type SessionEntry } from "./contracts"

export class TaskBindings {
  private taskBindings = new Map<string, SessionEntry[]>()
  private taskByThread = new Map<string, string>()

  constructor(
    private client: OpenCorvusClient,
    private adapters: () => ChannelAdapter[],
    private signal: AbortSignal,
  ) {}

  bindTask(taskID: string, entry: SessionEntry) {
    const key = conversationKey(entry.adapter.platform, entry.channel, entry.thread)
    const previous = this.taskByThread.get(key)
    if (previous && previous !== taskID) {
      const next = (this.taskBindings.get(previous) ?? []).filter((item) => !sameEntry(item, entry))
      if (next.length > 0) this.taskBindings.set(previous, next)
      else this.taskBindings.delete(previous)
    }
    this.taskByThread.set(key, taskID)
    const current = this.taskBindings.get(taskID) ?? []
    if (current.some((item) => sameEntry(item, entry))) return
    this.taskBindings.set(taskID, [...current, entry])
  }

  private findTaskBindings(taskID: string) {
    return this.taskBindings.get(taskID) ?? []
  }

  async findTaskBindingsForEvent(taskID: string) {
    const cached = this.findTaskBindings(taskID)
    if (cached.length > 0) return cached
    const result = await this.client.task.bindings({ taskID }, { signal: this.signal })
    this.signal.throwIfAborted()
    if (result.error || !result.data) {
      console.warn(`[ChannelRuntime] task.bindings failed for ${taskID}:`, JSON.stringify(result.error).slice(0, 500))
      return []
    }
    const sessions = result.data.flatMap((binding) => {
      const adapter = this.adapters().find((item) => item.platform === binding.platform)
      if (!adapter) return []
      return [
        {
          sessionId: taskID,
          adapter,
          channel: binding.channel,
          thread: binding.thread,
        },
      ]
    })
    for (const session of sessions) {
      this.bindTask(taskID, session)
    }
    return sessions
  }
}

function sameEntry(left: SessionEntry, right: SessionEntry) {
  return (
    left.adapter.platform === right.adapter.platform && left.channel === right.channel && left.thread === right.thread
  )
}
