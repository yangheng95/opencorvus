import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import type { PublicLocale } from "../content/public-market"
import type { RunReplay } from "../lib/run-replay"
import "./run-replay.css"

type Step = RunReplay["steps"][number]

export default function RunReplayViewer(props: { locale: PublicLocale; steps: Step[] }) {
  const zh = props.locale === "zh-cn"
  const words = zh ? {
    user_input: "会话输入", assistant_turn: "智能体回复", tool_call: "调用工具", tool_result: "工具结果",
    calendar_baseline: "日历基线", project_memory_baseline: "项目记忆基线", skill_surface_baseline: "可用技能基线", active_prefix_snapshot: "上下文前缀快照",
    compaction_checkpoint: "上下文压缩", permission_decision: "权限决定", session_control: "会话控制",
    started: "开始", completed: "完成", failed: "失败",
  } : {
    user_input: "Session input", assistant_turn: "Assistant turn", tool_call: "Tool call", tool_result: "Tool result",
    calendar_baseline: "Calendar baseline", project_memory_baseline: "Project memory baseline", skill_surface_baseline: "Available skills baseline", active_prefix_snapshot: "Context prefix snapshot",
    compaction_checkpoint: "Context compaction", permission_decision: "Permission decision", session_control: "Session control",
    started: "Started", completed: "Completed", failed: "Failed",
  }
  const locale = zh ? "zh-CN" : "en-US"
  const number = new Intl.NumberFormat(locale)
  const seconds = new Intl.NumberFormat(locale, { style: "unit", unit: "second", maximumFractionDigits: 3 })
  const elapsed = (event: Step) => seconds.format(event.elapsed / 1000)
  const label = (event: Step) => [words[event.control ?? event.kind], event.tool, event.status && words[event.status]].filter(Boolean).join(" · ")
  const [index, setIndex] = createSignal(0)
  const [playing, setPlaying] = createSignal(false)
  const current = () => props.steps[index()]!
  const last = () => props.steps.length - 1
  let rail: HTMLOListElement | undefined
  function seek(value: number) {
    setPlaying(false)
    setIndex(value)
  }
  function toggle() {
    if (index() === last()) setIndex(0)
    setPlaying(value => !value)
  }
  createEffect(() => {
    const i = index()
    const row = rail?.children[i] as HTMLElement | undefined
    if (row && rail) {
      if (row.offsetTop < rail.scrollTop) rail.scrollTop = row.offsetTop
      else if (row.offsetTop + row.offsetHeight > rail.scrollTop + rail.clientHeight)
        rail.scrollTop = row.offsetTop + row.offsetHeight - rail.clientHeight
    }
    if (!playing()) return
    if (i === last()) { setPlaying(false); return }
    const timer = window.setTimeout(() => setIndex(i + 1), 2200)
    onCleanup(() => window.clearTimeout(timer))
  })
  return (
    <section class="oc-replay" aria-label={zh ? "只读运行回放" : "Read-only run replay"}>
      <header>
        <strong><span aria-hidden="true">◷</span> {zh ? "只读回放" : "Read-only replay"}</strong>
        <span>{zh ? "等间隔播放 · 时间相对首条事件" : "Even playback · Times relative to first event"}</span>
      </header>
      <div class="replay-body">
        <ol ref={rail} aria-label={zh ? "事件时间线" : "Event timeline"}>
          <For each={props.steps}>{(step, i) =>
            <li><button aria-current={index() === i() ? "step" : undefined} onClick={() => seek(i())}>
              <span>{label(step)}</span><small>{elapsed(step)}</small>
            </button></li>
          }</For>
        </ol>
        <div class="replay-step" aria-live="polite" aria-atomic="true">
          <small>#{number.format(current().seq)} · {elapsed(current())}</small>
          <h2>{label(current())}</h2>
          <Show when={current().duration != null}>
            <p>{zh ? "工具耗时" : "Tool duration"} · {seconds.format(current().duration! / 1000)}</p>
          </Show>
          <Show when={current().tokens != null}>
            <p>{zh ? "词元用量" : "Tokens"} · {number.format(current().tokens!)}</p>
          </Show>
          <Show when={current().excerpt} fallback={<p>{zh ? "本事件仅展示运行信息。" : "Only event metadata is shared for this step."}</p>}>
            <div class="replay-quote"><small>{zh ? "原文摘录" : "Recorded excerpt"}</small>
              <blockquote dir="auto">{current().excerpt}</blockquote>
            </div>
          </Show>
        </div>
      </div>
      <footer>
        <button disabled={!index()} onClick={() => seek(index() - 1)}>{zh ? "上一步" : "Back"}</button>
        <button class="replay-play" disabled={!last()} onClick={toggle}>
          {playing() ? (zh ? "暂停" : "Pause") : index() === last() ? (zh ? "重播" : "Replay") : (zh ? "播放" : "Play")}
        </button>
        <button disabled={index() === last()} onClick={() => seek(index() + 1)}>{zh ? "下一步" : "Next"}</button>
        <input type="range" min={0} max={last()} value={index()} disabled={!last()}
          aria-label={zh ? "跳到事件" : "Jump to event"} aria-valuetext={label(current())}
          onInput={event => seek(event.currentTarget.valueAsNumber)} />
        <span>{number.format(index() + 1)} / {number.format(props.steps.length)}</span>
      </footer>
    </section>
  )
}
