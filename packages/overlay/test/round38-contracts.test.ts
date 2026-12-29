import { describe, expect, test } from "bun:test"
import {
  isMachineTaskSettlementBody,
  mailboxPresentation,
  matchesMailboxSearch,
  resolveMailboxServerSearchQuery,
} from "../src/utils/mailbox-presentation"
import { rsiDockGeometry, rsiDockResizeBounds } from "../src/utils/layout-tokens"

const zhDict: Record<string, string> = {
  "review.stream.step.runtime": "运行时",
  "mailbox.source.task_control": "任务控制",
  "mailbox.source.task_scheduler": "任务调度",
  "mailbox.source.permission": "权限请求",
  "mailbox.source.question": "问题请求",
  "mailbox.source.interaction": "交互",
  "mailbox.source.session_bridge": "会话桥接",
  "mailbox.category.progress": "进度",
  "mailbox.category.notification": "通知",
  "mailbox.category.status": "状态",
  "mailbox.category.decision": "决策",
  "mailbox.task_settled_summary": "任务「{{title}}」已完成本轮处理。",
  "common.error": "出错",
  "mailbox.permission_requested_summary": "请求工具权限：{{tool}}。",
  "interaction.icon.permission": "权限",
  "interaction.icon.question": "问题",
  "mailbox.activity_reconciliation_summary": "活动对账",
}

const enDict: Record<string, string> = {
  "review.stream.step.runtime": "Runtime",
  "mailbox.source.task_control": "Task control",
  "mailbox.source.task_scheduler": "Task scheduler",
  "mailbox.source.permission": "Permission",
  "mailbox.source.question": "Question",
  "mailbox.source.interaction": "Interaction",
  "mailbox.source.session_bridge": "Session bridge",
  "mailbox.category.progress": "Progress",
  "mailbox.category.notification": "Notification",
  "mailbox.category.status": "Status",
  "mailbox.category.decision": "Decision",
  "mailbox.task_settled_summary": "Task “{{title}}” finished processing.",
  "common.error": "Error",
  "mailbox.permission_requested_summary": "Permission requested for {{tool}}.",
  "interaction.icon.permission": "Permission",
  "interaction.icon.question": "Question",
  "mailbox.activity_reconciliation_summary": "Activity reconciliation",
}

function makeTranslator(dict: Record<string, string>) {
  return (key: string, vars?: Record<string, string | number>) => {
    let text = dict[key] ?? key
    if (vars) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.replaceAll(`{{${name}}}`, String(value))
      }
    }
    return text
  }
}

describe("Round 38 overlay logic contracts (ES-03, ES-06, ET-04)", () => {
  test("ES-03: resolveMailboxServerSearchQuery strips localized source/category labels while pushing down raw search terms", () => {
    const tZh = makeTranslator(zhDict)
    const tEn = makeTranslator(enDict)

    expect(resolveMailboxServerSearchQuery("任务控制", tZh)).toBe("")
    expect(resolveMailboxServerSearchQuery("任务控制 Atlas", tZh)).toBe("Atlas")
    expect(resolveMailboxServerSearchQuery("Task control", tEn)).toBe("")
    expect(resolveMailboxServerSearchQuery("Task control Atlas", tEn)).toBe("Atlas")
    expect(resolveMailboxServerSearchQuery("task-control", tZh)).toBe("task-control")
    expect(resolveMailboxServerSearchQuery("ES_IO_503", tEn)).toBe("ES_IO_503")

    const item = {
      subject: "Atlas delivery",
      body: "Task settled without visible text output.",
      sourceAgentID: "task-control",
      expertSquadID: undefined,
      taskTitle: "Atlas delivery",
      taskDirectory: "/tmp/North/Atlas",
      category: "status" as const,
      eventType: "task.settled",
      toolName: undefined,
    }
    expect(matchesMailboxSearch(item, "任务控制", { translate: tZh, projectName: "Atlas" })).toBe(true)
    expect(matchesMailboxSearch(item, "Task control", { translate: tEn, projectName: "Atlas" })).toBe(true)
  })

  test("ES-06: machine settlement without visible text output is suppressed under localized summary while preserving authored detail", () => {
    expect(isMachineTaskSettlementBody("Task settled without visible text output.")).toBe(true)
    expect(isMachineTaskSettlementBody("Task tsk_123 settled")).toBe(true)
    expect(isMachineTaskSettlementBody("Atlas review complete.")).toBe(false)

    const emptySettlement = mailboxPresentation({
      eventType: "task.settled",
      sourceAgentID: "task-control",
      taskTitle: "Atlas delivery",
      body: "Task settled without visible text output.",
    })
    expect(emptySettlement.kind).toBe("system")
    if (emptySettlement.kind === "system") {
      expect(emptySettlement.summary).toEqual({
        key: "mailbox.task_settled_summary",
        vars: { title: "Atlas delivery" },
      })
      expect(emptySettlement.detail).toBeUndefined()
    }

    const withExcerpt = mailboxPresentation({
      eventType: "task.settled",
      sourceAgentID: "task-control",
      taskTitle: "Atlas delivery",
      body: "Atlas review complete.",
    })
    expect(withExcerpt.kind).toBe("system")
    if (withExcerpt.kind === "system") {
      expect(withExcerpt.detail).toBe("Atlas review complete.")
    }
  })

  test("ET-04: rsiDockResizeBounds and rsiDockGeometry report exact reachable bounds and locked non-resizable state", () => {
    // 1024x768 at 150% scale: workspace ~1000px, rightDockMax 1440px, chatMin 540px (360*1.5), gapMd 18px
    const lockedBounds = rsiDockResizeBounds({
      workspaceWidth: 1000,
      scale: 1.5,
      rightDockMaxPx: 1440,
      chatMinPx: 540,
      gapMdPx: 18,
    })
    // cssMaxWidth = min(1000, 1440, max(min(460, 570), 442)) = 460; configuredMin = 570 -> min = 460, max = 460
    expect(lockedBounds.min).toBe(460)
    expect(lockedBounds.max).toBe(460)
    expect(lockedBounds.resizable).toBe(false)

    const lockedGeometry = rsiDockGeometry(460, 1.5, true, lockedBounds)
    expect(lockedGeometry.min).toBe(460)
    expect(lockedGeometry.now).toBe(460)
    expect(lockedGeometry.max).toBe(460)
    expect(lockedGeometry.resizable).toBe(false)

    // 1440x900 at 100% scale: workspace ~1400px, rightDockMax 960px, chatMin 360px, gapMd 12px
    const openBounds = rsiDockResizeBounds({
      workspaceWidth: 1400,
      scale: 1,
      rightDockMaxPx: 960,
      chatMinPx: 360,
      gapMdPx: 12,
    })
    expect(openBounds.min).toBe(380)
    expect(openBounds.max).toBe(960)
    expect(openBounds.resizable).toBe(true)

    const openGeometry = rsiDockGeometry(500, 1, true, openBounds)
    expect(openGeometry.min).toBe(380)
    expect(openGeometry.now).toBe(500)
    expect(openGeometry.max).toBe(960)
    expect(openGeometry.resizable).toBe(true)
  })
})
