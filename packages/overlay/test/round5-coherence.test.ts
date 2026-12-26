import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { getLocale, setLocale, setLocaleData, t } from "../src/utils/i18n"
import { canSubmitContinuousGoal, goalBudgetEditingTarget } from "../src/utils/continuous-goal-submit"
import {
  isWorkLedgerConversationSession,
  standaloneConversationWorkLedgerRow,
  validateConversationSelectionSession,
} from "../src/services/conversation-session"
import { localizedMailboxBody, localizedMailboxSource } from "../src/utils/mailbox-presentation"

describe("Round 5 coherence contracts", () => {
  test("R5-01: successor goal creation ignores completed goal budget lock and usage", () => {
    const completedGoal = {
      status: "complete" as const,
      tokenBudget: 120_000,
      turnBudget: 5,
      tokensUsed: 92_269,
      turnsAccepted: 1,
    }

    expect(goalBudgetEditingTarget("create", completedGoal)).toBeUndefined()
    expect(goalBudgetEditingTarget("details", completedGoal)).toBe(completedGoal)
    expect(goalBudgetEditingTarget("complete", completedGoal)).toBe(completedGoal)
    expect(goalBudgetEditingTarget(null, completedGoal)).toBe(completedGoal)

    expect(
      canSubmitContinuousGoal({
        mode: "create",
        editing: goalBudgetEditingTarget("create", completedGoal),
        objective: "Verify successor continuous goal with fresh budget",
        tokens: "80000",
        turns: "3",
        reason: "",
        resume: false,
      }),
    ).toBe(true)
  })

  test("R5-02: conversation selection accepts standalone top-level assistant sessions and validates experience", () => {
    const standaloneAssistant = {
      id: "ses_standalone_01",
      kind: "assistant",
      title: "Harbor exhibits",
      directory: "C:/repo-m",
      time: { created: 1000, updated: 2000 },
    }
    expect(
      validateConversationSelectionSession(standaloneAssistant, {
        sessionID: "ses_standalone_01",
        directory: "C:/repo-m",
        experience: "chat",
      }),
    ).toEqual(standaloneAssistant)
    expect(isWorkLedgerConversationSession(standaloneAssistant)).toBe(false)
    expect(standaloneConversationWorkLedgerRow(standaloneAssistant, "C:/repo-m")).toEqual({
      kind: "chat",
      experience: "chat",
      id: "ses_standalone_01",
      sessionID: "ses_standalone_01",
      title: "Harbor exhibits",
      directory: "C:/repo-m",
      created: 1000,
      started: 1000,
      updated: 2000,
      pinned: false,
      status: "idle",
    })

    const nativeWork = {
      id: "ses_work_01",
      kind: "assistant",
      directory: "C:/repo-m",
      metadata: { conversation: { experience: "work" } },
    }
    expect(
      validateConversationSelectionSession(nativeWork, {
        sessionID: "ses_work_01",
        experience: "work",
      }),
    ).toEqual(nativeWork)

    expect(() =>
      validateConversationSelectionSession(
        { id: "ses_mission_01", kind: "mission", directory: "C:/repo-m" },
        { sessionID: "ses_mission_01", experience: "chat" },
      ),
    ).toThrow("is a Mission and cannot open as a conversation")

    expect(() =>
      validateConversationSelectionSession(nativeWork, {
        sessionID: "ses_work_01",
        experience: "chat",
      }),
    ).toThrow("belongs to work, not chat")
  })

  test("R5-04 & R5-06: mailbox copy distinguishes read state and localizes system sources and bodies", async () => {
    const previousLocale = getLocale()
    setLocaleData("en-US", enUS)
    setLocaleData("zh-CN", zhCN)
    try {
      await setLocale("zh-CN")
      expect(t("mailbox.caught_up")).toBe("全部消息已读")
      expect(localizedMailboxSource("interaction.permission")).toBe("权限请求")
      expect(localizedMailboxSource("interaction.question")).toBe("交互提问")
      expect(localizedMailboxSource("interaction.resolve")).toBe("交互状态")
      expect(localizedMailboxSource("session.bridge")).toBe("会话桥接")
      expect(localizedMailboxSource("task-control.activity-reconciliation")).toBe("任务控制")
      expect(localizedMailboxSource("custom-agent")).toBe("custom-agent")

      expect(localizedMailboxBody("Permission requested: dispatch_agents", "Pier status QA")).toEqual({
        summary: "请求工具权限：dispatch_agents。",
        hasTechnicalDetail: true,
      })
      expect(
        localizedMailboxBody(
          "Task-root activation for Task tsk_01 is inapplicable under Task tsk_01 stop pev_02",
          "Pier status QA",
        ),
      ).toEqual({
        summary: "任务「Pier status QA」已停止，挂起的启动操作未继续执行。",
        hasTechnicalDetail: true,
      })
      expect(localizedMailboxBody("Task tsk_01 settled ingress art_02", "Pier status QA")).toEqual({
        summary: "任务「Pier status QA」已完成本轮处理。",
        hasTechnicalDetail: true,
      })
      expect(
        localizedMailboxBody("External activity outcome requires operator reconciliation", "Pier status QA"),
      ).toEqual({
        summary: "外部活动结果需要人工核实。",
        hasTechnicalDetail: true,
      })
      expect(localizedMailboxBody("普通中文说明", "Pier status QA")).toEqual({
        summary: "普通中文说明",
        hasTechnicalDetail: false,
      })

      await setLocale("en-US")
      expect(t("mailbox.caught_up")).toBe("All messages read")
      expect(localizedMailboxSource("interaction.permission")).toBe("Permission request")
      expect(localizedMailboxSource("session.bridge")).toBe("Session bridge")
      expect(localizedMailboxBody("Permission requested: dispatch_agents", "Pier status QA")).toEqual({
        summary: "Permission requested for dispatch_agents.",
        hasTechnicalDetail: true,
      })
      expect(
        localizedMailboxBody(
          "Task-root activation for Task tsk_01 is inapplicable under Task tsk_01 stop pev_02",
          "Pier status QA",
        ),
      ).toEqual({
        summary: 'Task “Pier status QA” was stopped before the pending activation could run.',
        hasTechnicalDetail: true,
      })
    } finally {
      await setLocale(previousLocale)
    }
  })
})
