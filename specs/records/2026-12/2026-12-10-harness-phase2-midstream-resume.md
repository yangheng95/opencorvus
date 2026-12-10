# Harness Phase 2（A2）：半截流工具事实封存与瞬时断网安全续跑

## Recall

- **用户原始要求**：基于全局 Harness（智能体运行框架）与成熟产品（Claude Code、OpenAI Codex、DeepSeek Harness）的差距分析，直接落地系统性改进与功能补全。
- **本批聚焦问题（D-04 / A2）**：
  - `self-paper` 实跑出现 2 次 `ProcessorUnsafeRetryError` 与 1 次 `completed without a durable reply`。
  - 直接触发点：`packages/opencorvus/src/session/processor.ts:891` 在 `cleanupAttemptBeforeRetry` 中检测到 `scope.toolExecutionStarted === true` 后直接抛 `ProcessorUnsafeRetryError`，跳过一切恢复并把 `input.assistantMessage.error` 标为终态错误、返回 `"stop"`，直接杀死整条 Session/Task。
  - 根因：`withLLMActivity` 确实不能在同一次尝试里用旧的 `messages`（不包含已执行工具结果）原地重放，否则会重复执行有副作用的工具；但已落盘的工具调用结果是合法的持久历史，只需中止当前 `withLLMActivity` 尝试、收敛未完成工具 Part、将该步以 `finish: "tool-calls"` 封存并返回 `"continue"`，由外层 `SessionLoop` 带着最新持久化 `MessageStore` 历史续跑下一步即可。
- **横向审计范围（全部 `SessionProcessor.create` 生产入口）**：
  1. `packages/opencorvus/src/session/loop.ts:2085`（`SessionLoop.processTurn`：覆盖普通 Chat/Work、投射 Worker 与 Task-root Orchestrator）→ 启用 `allowMidStreamToolContinuation: true`。
  2. `packages/opencorvus/src/session/compaction.ts:1122`（Compaction 内部多步 `prepareStep`）→ 保持 `allowMidStreamToolContinuation = false`，沿用既有压缩失败控制面。
  3. `packages/opencorvus/src/session/loop.ts:5186`（`resumePermissionContinuation`）与独立单步调用（如 `processor-producer-boundary.test.ts`）→ 保持默认 `false`，维持无外层循环时的严格单步契约。
- **验收指标**：
  1. 普通会话/Worker 在至少一个工具已执行落盘后遭遇可重试瞬时断流（如 `ECONNRESET`、5xx、流空闲超时），不重复执行已提交工具，将本步封存为 `finish: "tool-calls"`、按退避等待后返回 `"continue"`，由 `SessionLoop` 自动续跑下一步并输出耐久终态回复。
  2. Task-root 续持助手消息（`retainAssistantOnToolContinuation: true`）在同样断流后保持打开态并返回 `"continue"`，不提前误结或触发 `completed without a durable reply`。
  3. 同一用户轮次连续瞬时断流超过上限（`MAX_MID_STREAM_TOOL_CONTINUATIONS = 3`）时熔断回落为明确 `ProcessorUnsafeRetryError` 终态错误，绝不死循环；中间任意一步正常完成即重置计数。
  4. 退避期间收到外部取消（`abort`）时立即终止并落盘 `MessageAbortedError`，不泄漏续跑。
  5. 既有 `processor-llm-activity-retry.test.ts`、`processor-producer-boundary.test.ts`、`processor-retry-diagnostics.test.ts`、`tool-request-conflict-host-fault.test.ts` 全部通过。
- **硬约束**：无数据库 Schema 变更；不破坏 `ProcessorUnsafeRetryError` 类与错误诊断格式；不触碰无关工作区改动与 `14964` 预览进程。
