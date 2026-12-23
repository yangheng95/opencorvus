import { expect, test } from "bun:test"
import {
  isComposerSubmissionActiveForScope,
  planAcceptedComposerCleanup,
  shouldClearComposerSubmissionErrorOnTextEdit,
  type ChatAttachment,
} from "../src/components/ChatComposer.contract"
import { ComposerMentionDirectiveError } from "../src/services/composer-mention"

const csvAttachment: ChatAttachment = {
  kind: "file",
  sha: "sha256-csv",
  mime: "text/csv",
  url: "/attachment/prj_1/orders.csv",
  filename: "orders.csv",
  size: 96,
}

const nextAttachment: ChatAttachment = {
  kind: "file",
  sha: "sha256-next",
  mime: "text/plain",
  url: "/attachment/prj_1/notes.txt",
  filename: "notes.txt",
  size: 42,
}

test("clears accepted attachments for file-only submissions even without a text draft revision", () => {
  expect(planAcceptedComposerCleanup({
    ownsCurrentScope: true,
    authorityCurrent: true,
    authoredText: "",
    revision: undefined,
    currentAttachments: [csvAttachment],
    sentAttachments: [csvAttachment],
  })).toEqual({
    clearSentAttachments: true,
    clearDraftRevision: false,
  })
})

test("clears accepted attachments when the operator already started typing follow-up text", () => {
  expect(planAcceptedComposerCleanup({
    ownsCurrentScope: true,
    authorityCurrent: true,
    authoredText: "Analyze orders.csv",
    revision: {
      key: "session:ses_1",
      entry: { text: "Now give me just the total", updated: 200 },
    },
    currentAttachments: [csvAttachment],
    sentAttachments: [csvAttachment],
  })).toEqual({
    clearSentAttachments: true,
    clearDraftRevision: false,
  })
})

test("clears both accepted attachments and matching draft revision for normal text+attachment submissions", () => {
  expect(planAcceptedComposerCleanup({
    ownsCurrentScope: true,
    authorityCurrent: true,
    authoredText: "Analyze orders.csv",
    revision: {
      key: "session:ses_1",
      entry: { text: "Analyze orders.csv", updated: 100 },
    },
    currentAttachments: [csvAttachment],
    sentAttachments: [csvAttachment],
  })).toEqual({
    clearSentAttachments: true,
    clearDraftRevision: true,
  })
})

test("preserves newly staged attachments when attachments changed before acceptance landed", () => {
  expect(planAcceptedComposerCleanup({
    ownsCurrentScope: true,
    authorityCurrent: true,
    authoredText: "Analyze orders.csv",
    revision: {
      key: "session:ses_1",
      entry: { text: "Analyze orders.csv", updated: 100 },
    },
    currentAttachments: [nextAttachment],
    sentAttachments: [csvAttachment],
  })).toEqual({
    clearSentAttachments: false,
    clearDraftRevision: false,
  })
})

test("clears background draft revision without touching another conversation's staged attachments after navigation", () => {
  expect(planAcceptedComposerCleanup({
    ownsCurrentScope: false,
    authorityCurrent: true,
    authoredText: "Analyze orders.csv",
    revision: {
      key: "session:ses_1",
      entry: { text: "Analyze orders.csv", updated: 100 },
    },
    currentAttachments: [nextAttachment],
    sentAttachments: [csvAttachment],
  })).toEqual({
    clearSentAttachments: false,
    clearDraftRevision: true,
  })
})

test("submission lock stays active only for the owning draft key and selection epoch", () => {
  const active = { generation: 1, key: "session:ses_a", epoch: 10 }
  expect(isComposerSubmissionActiveForScope(active, "session:ses_a", 10)).toBe(true)
  expect(isComposerSubmissionActiveForScope(active, "launcher:new:%2Fws:p1", 11)).toBe(false)
  expect(isComposerSubmissionActiveForScope(active, "session:ses_b", 11)).toBe(false)
  expect(isComposerSubmissionActiveForScope(active, "session:ses_a", 12)).toBe(false)
  expect(isComposerSubmissionActiveForScope(undefined, "session:ses_a", 10)).toBe(false)
})

test("submission lock follows launcher-to-session scope promotion on the same submission", () => {
  const promoted = { generation: 2, key: "session:ses_new", epoch: 15 }
  expect(isComposerSubmissionActiveForScope(promoted, "session:ses_new", 15)).toBe(true)
  expect(isComposerSubmissionActiveForScope(promoted, "launcher:new:%2Fws:p1", 15)).toBe(false)
})

test("clears mention directive validation errors when the draft text changes while preserving runtime failures", () => {
  const directiveFailure = {
    cause: new ComposerMentionDirectiveError("malformed_reference", '@squad("unclosed'),
    authoredText: '@squad("unclosed',
    outcome: "preparation_failed" as const,
  }
  const runtimeFailure = {
    cause: new Error("Server unreachable"),
    authoredText: "Ship the release",
    outcome: "receipt_unconfirmed" as const,
  }

  expect({
    clearsDirectiveOnEdit: shouldClearComposerSubmissionErrorOnTextEdit(directiveFailure, '@squad("base") '),
    keepsDirectiveOnUnchangedText: shouldClearComposerSubmissionErrorOnTextEdit(directiveFailure, '@squad("unclosed'),
    keepsRuntimeFailureOnEdit: shouldClearComposerSubmissionErrorOnTextEdit(runtimeFailure, "Ship the release now"),
    handlesMissingFailure: shouldClearComposerSubmissionErrorOnTextEdit(undefined, "Anything"),
  }).toEqual({
    clearsDirectiveOnEdit: true,
    keepsDirectiveOnUnchangedText: false,
    keepsRuntimeFailureOnEdit: false,
    handlesMissingFailure: false,
  })
})
