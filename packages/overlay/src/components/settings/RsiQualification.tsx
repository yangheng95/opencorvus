import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { isWorkspaceRelativeFile } from "@opencorvus-ai/util/workspace-file"
import type { RsiEvolveResponse, RsiOverviewResponse, RsiScope, triggerRsiEvolution } from "../../services/rsi-genome"
import { pending } from "./rsi-control"
import { formatRsiQualificationSourceOptions } from "./rsi-presentation"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Checkbox } from "../ui/Checkbox"
import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
import { SelectField } from "../ui/SelectField"
import { TextField } from "../ui/TextField"

type Qualification = NonNullable<Parameters<typeof triggerRsiEvolution>[0]["qualification"]>
type Source = RsiOverviewResponse["replaySources"][number]

export default function RsiQualification(props: {
  sources: Source[]
  operations: RsiOverviewResponse["operations"]
  replayIsolation?: RsiOverviewResponse["replayIsolation"]
  scope: RsiScope
  busyAction: string | null
  submit: (input: Qualification) => Promise<RsiEvolveResponse | void>
}) {
  const [selected, select] = createSignal("")
  const [submitted, setSubmitted] = createSignal<{ id: string; source: string }>()
  const [submitting, setSubmitting] = createSignal(false)
  const [includeInitialSessionMemory, setIncludeInitialSessionMemory] = createSignal(false)
  let mounted = true
  onCleanup(() => {
    mounted = false
  })
  // A queued qualification can still fail the asynchronous snapshot check.
  createEffect(() => {
    const draft = submitted()
    if (!draft) return
    const op = props.operations.find((op) => op.operationID === draft.id)
    if (!op || pending(op)) return
    if (op.state === "failed" || op.state === "rejected" || op.state === "conflict") select(draft.source)
    setSubmitted()
  })
  const source = createMemo(() => props.sources.find((s) => s.occurrenceID === selected()))
  const sourceOptions = createMemo(() =>
    formatRsiQualificationSourceOptions(
      props.sources,
      { session: t("rsi.qualify.session"), task: t("rsi.qualify.task"), mission: t("rsi.qualify.mission") },
      localeTag(),
    ),
  )
  const optionForSource = (item: Source) =>
    sourceOptions().get(item.occurrenceID) ?? { label: item.title, description: "", title: item.title }
  const [family, setFamily] = createSignal("")
  const [file, setFile] = createSignal("")
  const [format, setFormat] = createSignal("json")
  const [expected, setExpected] = createSignal("")
  const [bucket, setBucket] = createSignal<Qualification["bucket"]>("hot")
  const buckets = () =>
    [
      { value: "hot", label: t("rsi.qualify.hot") },
      { value: "anchor_holdout", label: t("rsi.qualify.anchor") },
      { value: "ood_holdout", label: t("rsi.qualify.ood") },
      { value: "meta_holdout", label: t("rsi.qualify.meta") },
    ] as const
  const path = createMemo(() => file().trim().replaceAll("\\", "/"))
  const invalidPath = () => file().length > 0 && !isWorkspaceRelativeFile(path())
  const content = createMemo<unknown>(() => {
    if (format() === "text") return expected()
    try {
      return JSON.parse(expected())
    } catch {
      return undefined
    }
  })
  const invalidContent = () => expected().length > 0 && content() === undefined
  const canAuthorizeInitialMemory = createMemo(() => {
    const item = source()
    return props.scope === "project" && item?.kind === "session" && item.hasInitialSessionMemory === true
  })
  const request = createMemo((): Qualification | undefined => {
    const item = source()
    if (
      !item?.initialTree ||
      !item.finalTree ||
      !family().trim() ||
      !path() ||
      invalidPath() ||
      !expected() ||
      invalidContent()
    )
      return
    const ref = JSON.stringify({ path: path(), format: format(), content: content() })
    return {
      sourceOccurrenceIDs: [item.occurrenceID],
      authorized: true,
      ...(canAuthorizeInitialMemory() && includeInitialSessionMemory() ? { includeInitialSessionMemory: true as const } : {}),
      familyID: family().trim(),
      bucket: bucket(),
      domain: item.kind === "mission" ? "mission_coordination" : undefined,
      verifier: {
        kind: "workspace",
        checkerID: "artifact-content",
        checkerRevision: "1",
        expectedArtifactRefs: [ref],
        proof: "snapshot_transition",
        failureRef: item.initialTree,
        successRef: item.delivery,
      },
    }
  })
  const qualifyBusy = () => submitting() || props.busyAction === "qualify"
  const busy = () => Boolean(props.busyAction) || submitting()
  return (
    <Disclosure.Root class="rsi-sub-disclosure" variant="surface" size="sm" data-ui="rsi-qualification">
      <Disclosure.Trigger indicatorPosition="end">
        <span>{t("rsi.qualify.title")}</span>
      </Disclosure.Trigger>
      <Disclosure.Content class="rsi-sub-disclosure__body" aria-busy={qualifyBusy() || undefined}>
        <Show when={props.replayIsolation && !props.replayIsolation.available}>
          <Feedback tone="warning" data-ui="rsi-replay-isolation-notice">
            {t("rsi.qualify.isolation_unavailable", {
              backend: props.replayIsolation!.backend,
            })}
          </Feedback>
        </Show>
        <p class="rsi-genome-item-summary">{t("rsi.reason.sourceHelp")}</p>
        <Show when={props.sources.length} fallback={<p class="rsi-genome-item-summary">{t("rsi.qualify.empty")}</p>}>
          <SelectField
            options={props.sources.map((s) => {
              const copy = optionForSource(s)
              return { value: s.occurrenceID, label: copy.label, description: copy.description }
            })}
            value={selected()}
            triggerTitle={source() ? optionForSource(source()!).title : undefined}
            ariaLabel={t("rsi.qualify.source")}
            placeholder={t("rsi.qualify.source")}
            onChange={(value) => {
              if (qualifyBusy()) return
              setSubmitted()
              select(value)
              setFile("")
              setExpected("")
              setFamily("")
              setIncludeInitialSessionMemory(false)
            }}
          />
          <Show when={source()}>
            {(item) => (
              <Show
                when={item().initialTree && item().finalTree}
                fallback={<p class="rsi-genome-item-summary">{t("rsi.reason.source")}</p>}
              >
                <div class="rsi-qualify-grid">
                  <TextField.Root size="sm">
                    <TextField.Label>{t("rsi.qualify.family")}</TextField.Label>
                    <TextField.Input
                      spellcheck={false}
                      autocomplete="off"
                      autocapitalize="off"
                      readOnly={qualifyBusy()}
                      value={family()}
                      onInput={(e) => setFamily(e.currentTarget.value)}
                    />
                  </TextField.Root>
                  <div class="rsi-qualify-field">
                    <span class="rsi-genome-stat-label">{t("rsi.qualify.use")}</span>
                    <SelectField
                      options={[...buckets()]}
                      value={bucket()}
                      ariaLabel={t("rsi.qualify.use")}
                      onChange={(value) => {
                        if (qualifyBusy()) return
                        const option = buckets().find((b) => b.value === value)
                        if (option) setBucket(option.value)
                      }}
                    />
                  </div>
                  <TextField.Root size="sm" invalid={invalidPath()}>
                    <TextField.Label>{t("rsi.qualify.path")}</TextField.Label>
                    <TextField.Input
                      spellcheck={false}
                      autocomplete="off"
                      autocapitalize="off"
                      readOnly={qualifyBusy()}
                      value={file()}
                      onInput={(e) => setFile(e.currentTarget.value)}
                    />
                    <Show when={invalidPath()}>
                      <TextField.ErrorMessage role="alert">{t("rsi.qualify.invalid_path")}</TextField.ErrorMessage>
                    </Show>
                  </TextField.Root>
                  <div class="rsi-qualify-field">
                    <span class="rsi-genome-stat-label">{t("rsi.qualify.format")}</span>
                    <SelectField
                      options={[
                        { value: "json", label: "JSON" },
                        { value: "text", label: t("rsi.qualify.text") },
                      ]}
                      value={format()}
                      ariaLabel={t("rsi.qualify.format")}
                      onChange={(value) => {
                        if (qualifyBusy()) return
                        setFormat(value)
                      }}
                    />
                  </div>
                </div>
                <TextField.Root size="sm" invalid={invalidContent()}>
                  <TextField.Label>{t("rsi.qualify.content")}</TextField.Label>
                  <TextField.TextArea
                    rows={4}
                    spellcheck={false}
                    readOnly={qualifyBusy()}
                    value={expected()}
                    onInput={(e) => setExpected(e.currentTarget.value)}
                  />
                  <Show when={invalidContent()}>
                    <TextField.ErrorMessage role="alert">{t("rsi.qualify.invalid")}</TextField.ErrorMessage>
                  </Show>
                </TextField.Root>
                <Show when={canAuthorizeInitialMemory()}>
                  <Checkbox
                    class="rsi-qualify-memory"
                    checked={includeInitialSessionMemory()}
                    onChange={(checked) => {
                      if (qualifyBusy()) return
                      setIncludeInitialSessionMemory(checked)
                    }}
                    description={t("rsi.qualify.include_memory_help")}
                  >
                    {t("rsi.qualify.include_memory")}
                  </Checkbox>
                </Show>
                <p class="rsi-genome-item-summary">{t("rsi.qualify.consent")}</p>
                <div class="rsi-genome-item-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="solid"
                    tone="accent"
                    disabled={!request()}
                    aria-disabled={busy() || undefined}
                    aria-busy={qualifyBusy() || undefined}
                    onClick={async () => {
                      const input = request()
                      if (!input || busy()) return
                      const submittedSource = selected()
                      setSubmitting(true)
                      try {
                        const op = await props.submit(input)
                        if (!mounted || !op) return
                        if (pending(op)) setSubmitted({ id: op.operationID, source: submittedSource })
                        if ((pending(op) || op.state === "done") && selected() === submittedSource) {
                          select("")
                          setFamily("")
                          setFile("")
                          setExpected("")
                          setIncludeInitialSessionMemory(false)
                        }
                      } finally {
                        if (mounted) setSubmitting(false)
                      }
                    }}
                  >
                    {props.scope === "global" ? t("rsi.qualify.global") : t("rsi.qualify.project")}
                  </Button>
                </div>
              </Show>
            )}
          </Show>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}
