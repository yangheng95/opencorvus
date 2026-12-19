import { createEffect, createMemo, createSignal, Show } from "solid-js"
import { isWorkspaceRelativeFile } from "@opencorvus-ai/util/workspace-file"
import type { RsiEvolveResponse, RsiOverviewResponse, RsiScope, triggerRsiEvolution } from "../../services/rsi-genome"
import { pending } from "./rsi-control"
import { localeTag, t } from "../../utils/i18n"
import { Button } from "../ui/Button"
import { Disclosure } from "../ui/Disclosure"
import { Icon } from "../ui/Icon"
import { SelectField } from "../ui/SelectField"
import { TextField } from "../ui/TextField"

type Qualification = NonNullable<Parameters<typeof triggerRsiEvolution>[0]["qualification"]>
type Source = RsiOverviewResponse["replaySources"][number]

function sourceLabel(source: Source) {
  const names = { session: t("rsi.qualify.session"), task: t("rsi.qualify.task"), mission: t("rsi.qualify.mission") }
  return [names[source.kind], source.title, source.agent, new Date(source.time).toLocaleString(localeTag())].join(" · ")
}

export default function RsiQualification(props: {
  sources: Source[]
  operations: RsiOverviewResponse["operations"]
  scope: RsiScope
  busyAction: string | null
  submit: (input: Qualification) => Promise<RsiEvolveResponse | void>
}) {
  const [selected, select] = createSignal("")
  const [submitted, setSubmitted] = createSignal<{ id: string; source: string }>()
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
  const request = createMemo((): Qualification | undefined => {
    const item = source()
    if (!item?.initialTree || !family().trim() || !path() || invalidPath() || !expected() || invalidContent()) return
    const ref = JSON.stringify({ path: path(), format: format(), content: content() })
    return {
      sourceOccurrenceIDs: [item.occurrenceID],
      authorized: true,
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
  return (
    <Disclosure.Root class="rsi-qualification-disclosure" variant="surface" size="md" data-ui="rsi-qualification">
      <Disclosure.Trigger indicatorPosition="end" class="rsi-qualification-trigger">
        <span class="rsi-qualification-trigger__title">
          <Icon name="permission-workspace-auto" size="standard" />
          <span>{t("rsi.qualify.title")}</span>
        </span>
      </Disclosure.Trigger>
      <Disclosure.Content class="rsi-qualification-body" inert={props.busyAction === "qualify"}>
        <p class="rsi-genome-item-summary">{t("rsi.reason.sourceHelp")}</p>
        <Show when={props.sources.length} fallback={<p class="rsi-genome-item-summary">{t("rsi.qualify.empty")}</p>}>
          <SelectField
            options={props.sources.map((s) => ({ value: s.occurrenceID, label: sourceLabel(s) }))}
            value={selected()}
            ariaLabel={t("rsi.qualify.source")}
            placeholder={t("rsi.qualify.source")}
            onChange={(value) => {
              setSubmitted()
              select(value)
              setFile("")
              setExpected("")
              setFamily("")
            }}
          />
          <Show when={source()}>
            {(item) => (
              <Show when={item().initialTree} fallback={<p class="rsi-genome-item-summary">{t("rsi.reason.source")}</p>}>
                <div class="rsi-qualify-grid">
                  <TextField.Root size="sm">
                    <TextField.Label>{t("rsi.qualify.family")}</TextField.Label>
                    <TextField.Input value={family()} onInput={(e) => setFamily(e.currentTarget.value)} />
                  </TextField.Root>
                  <div class="rsi-qualify-field">
                    <span class="rsi-genome-stat-label">{t("rsi.qualify.use")}</span>
                    <SelectField
                      options={[...buckets()]}
                      value={bucket()}
                      ariaLabel={t("rsi.qualify.use")}
                      onChange={(value) => {
                        const option = buckets().find((b) => b.value === value)
                        if (option) setBucket(option.value)
                      }}
                    />
                  </div>
                  <TextField.Root size="sm" invalid={invalidPath()}>
                    <TextField.Label>{t("rsi.qualify.path")}</TextField.Label>
                    <TextField.Input value={file()} onInput={(e) => setFile(e.currentTarget.value)} />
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
                      onChange={setFormat}
                    />
                  </div>
                </div>
                <TextField.Root size="sm" invalid={invalidContent()}>
                  <TextField.Label>{t("rsi.qualify.content")}</TextField.Label>
                  <TextField.TextArea rows={4} value={expected()} onInput={(e) => setExpected(e.currentTarget.value)} />
                  <Show when={invalidContent()}>
                    <TextField.ErrorMessage role="alert">{t("rsi.qualify.invalid")}</TextField.ErrorMessage>
                  </Show>
                </TextField.Root>
                <p class="rsi-genome-item-summary">{t("rsi.qualify.consent")}</p>
                <div class="rsi-genome-item-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="solid"
                    tone="accent"
                    disabled={!!props.busyAction || !request()}
                    onClick={async () => {
                      const input = request()
                      if (!input) return
                      const op = await props.submit(input)
                      if (!op) return
                      if (pending(op)) setSubmitted({ id: op.operationID, source: selected() })
                      if (pending(op) || op.state === "done") select("")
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
