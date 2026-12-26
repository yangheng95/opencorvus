import { describe, expect, test } from "bun:test"
import { forkCompletion } from "../src/app/work-ledger-actions"
import { replacementPreviewFeedback } from "../src/components/WorkspaceSearchPanel.preview"
import { getLocale, setLocale } from "../src/utils/i18n"
import { mailboxPresentation } from "../src/utils/mailbox-presentation"
import { describePermissionGrantScope } from "../src/utils/permission-grant-scope"

describe("Round 20 overlay data contracts", () => {
  test("C06: authorship is independent of the source label and message contents", () => {
    const body = "Permission requested: git status\n  Keep this indentation.  "
    const item = { body, sourceAgentID: "interaction.permission", taskTitle: "Ledger" }
    expect(mailboxPresentation(item)).toEqual({ kind: "authored", body })
    expect(mailboxPresentation({ ...item, eventType: "mailbox.message" })).toEqual({ kind: "authored", body })
  })

  test("C06: system events use the event and source identifiers and preserve the original detail", () => {
    const item = { body: "evt_42", taskTitle: "Ledger", sourceAgentID: "interaction.permission" }
    expect(mailboxPresentation({ ...item, eventType: "interaction.requested" })).toEqual({
      kind: "system",
      eventType: "interaction.requested",
      sourceKey: "mailbox.source.permission",
      summary: { key: "interaction.icon.permission" },
      body: item.body,
      detail: item.body,
    })
    expect(mailboxPresentation({ ...item, sourceAgentID: "task-scheduler", eventType: "task.settled" })).toMatchObject({
      kind: "system",
      summary: { key: "mailbox.task_settled_summary", vars: { title: item.taskTitle } },
      body: item.body,
    })
    expect(mailboxPresentation({
      ...item, eventType: "interaction.requested", sourceAgentID: "task-control.activity-reconciliation",
    })).toMatchObject({ kind: "system", summary: { key: "mailbox.activity_reconciliation_summary" } })
  })

  test("C07: one preview failure resolves against each current locale and retains transport diagnostics", async () => {
    const previous = getLocale()
    const directory = "C:/work/project"
    const path = "https://example.test/replace"
    const error = Object.assign(new Error(directory), { method: "POST", status: 409, path })
    const issue = { error }
    // Observe the lookup identity independently of the translated wording.
    const lookup = (key: string) => JSON.stringify({ locale: getLocale(), key })
    try {
      for (const locale of ["en-US", "zh-CN"]) {
        await setLocale(locale)
        const feedback = replacementPreviewFeedback(issue, lookup)
        expect(JSON.parse(feedback.message)).toEqual({ locale, key: "workspace_search.failed" })
        expect(feedback.tone).toBe("error")
        expect(feedback.details).toContain(`HTTP POST 409 ${path}`)
        expect(feedback.details).toContain(directory)
      }
    } finally {
      await setLocale(previous)
    }
  })

  test("C08: committed fork refresh survives supersession during admission or after selection", () => {
    const origin = { selectEpoch: 3, workspaceEpoch: 10, admissionSequence: 20 }
    const change: ReturnType<typeof forkCompletion>["change"] = { sessionID: "ses_fork", conversationExperience: "work" }
    for (const advance of [{ selectEpoch: 4 }, { workspaceEpoch: 11 }, { admissionSequence: 21 }]) {
      expect(forkCompletion("ses_fork", "work", origin, { ...origin, ...advance })).toEqual({
        change,
        navigation: "keep-selection",
      })
    }
    expect(forkCompletion("ses_fork", "work", origin, origin)).toEqual({ change, navigation: "open-fork" })
  })

  test("C10: shell prefix grants retain directory, command boundaries, redirection and escalation separately", () => {
    const prefixes = ["git status", "git log"]
    for (const workingDirectory of ["/work/alpha", "/work/beta"]) {
      for (const redirects of [false, true]) {
        for (const sandboxEscalated of [false, true]) {
          const descriptor = describePermissionGrantScope({
            grant_pattern: {
              kind: "shell_prefix",
              working_directory: workingDirectory,
              prefixes,
              has_redirects: redirects,
              ...(sandboxEscalated ? { sandbox_escalated: true } : {}),
            },
          })
          expect(descriptor.kind).toBe("shell_prefix")
          expect(descriptor.vars).toEqual({ workingDirectory, prefixes, redirects, sandboxEscalated })
        }
      }
    }
  })
})
