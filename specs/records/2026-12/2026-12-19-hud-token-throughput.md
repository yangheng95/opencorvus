# HUD Token 生成速率（`token/s`）精确计量、流式实时估算与全链路展示方案

> 日期：2026-12-19
> 范围：`packages/util`（共享脚本权重与单步吞吐计算纯函数）、`packages/opencorvus`（`message.ts`、`processor.ts`、`context-diagnostics.ts`、`util/token.ts`）、`packages/sdk`（OpenAPI 与生成类型同步）、`packages/overlay`（`tree-writer.ts`、`session-context.ts`、`floating-status-telemetry.ts`、`FloatingStatusHud.tsx`、`floating-status-hud.css`、`en-US.json`、`zh-CN.json`）

---

## Recall

- **用户原始要求**：
  - `在hud中加入token/s的显示，注意考虑全面，计算要正确`
- **验收指标**：
  1. 在底部遥测 HUD（Heads-Up Display，抬头状态栏，即 `FloatingStatusHud`）中展示模型输出生成速率（`tok/s`），且点击 Token 用量浮窗可查看完整明细（最新一步 `tok/s`、会话加权平均 `tok/s`、首字延迟 TTFT（Time To First Token，首 Token 延迟）及对应生成 Token/耗时依据）。
  2. 计算严格正确且覆盖全部边界：
     - **分子**：严格采用模型实际生成的输出 Token（`tokens.output + tokens.reasoning`），既不遗漏已从 `output` 拆出的推理 Token（`Session.getUsage` 将 `reasoning` 与正文 `output` 拆分计费），也绝不混入提示词/缓存输入 Token。
     - **分母（后端权威单调时钟）**：采用 `performance.now()` 按次尝试（Attempt）独立计量，彻底隔离：① 重试失败尝试与退避等待；② Phase 2 本地工具执行时长（在 `finish-step` 即刻落点，即使 `deferredStepFinish` 延迟落盘亦保留原值）；③ 服务端工具暂停区间（`run.pause`/`run.resume`）；④ 隐式推理（Hidden Reasoning，如部分推理模型 `tokens.reasoning > 0` 且未流式下发 `reasoning-delta`，此时以整步时长 `durationMs` 替代极短正文突发窗口，避免 1000+ tok/s 虚假尖峰）；⑤ 单包突发/极短 1-token 回复（`outputDurationMs < 100ms` 或 `outputTokens < 2` 时回退 `durationMs`）；⑥ 压缩摘要步（`summary === true`）与零输出/异常中断步。
     - **多步会话均值（杜绝辛普森悖论）**：严格按加权汇总 $\sum (\text{output}_i + \text{reasoning}_i) / (\sum \text{generationMs}_i / 1000)$ 计算，且分子分母仅累加**同一集合内具备有效 `timing` 的实测步**，旧历史无 `timing` 步骤绝不参与分子拉偏。
     - **流式实时 `~tok/s` 与结算无缝切换**：目标会话主动流式输出（`text-delta`、`reasoning`、工具入参 `pending` `raw`）时，复用与后端同源的 CJK 敏感脚本密度权重实时估算，满足热身阈值（`>= 300ms` 且 `>= 4` 估算 Token）后以 `~XX.X tok/s` 实时刷新；一旦工具开始运行（`tool` 进入 `running`）、会话暂停/终态或收到 `step-finish`，立即停止估算计时并无缝切换为服务端权威精确值（去除 `~`），不因工具执行空转拉低速率。
     - **多会话与作用域隔离**：流式估算与结算读数严格按目标 `sessionID`（直接会话或专家团 Task 的 `orchestrator` 会话）隔离，子 Agent 并行流式绝不覆盖父会话 HUD；`Today` 全局作用域不伪造跨模型混合速率。
     - **持久化与跨刷新**：`StepFinishPart.timing` 随 `PartTable` JSON 列自动持久化，无需破坏性数据库迁移，刷新或重开历史会话后仍准确展示实测 `tok/s`。
  3. 通过前后端聚焦正向单元测试、`check:css-tokens`、`check:i18n`、`check:architecture-index`、`api:routes-check`、`docs:check`、`typecheck`、`overlay build` 及真实 `openai/gpt-6.1-sol` + 可见桌面浏览器 GUI（`en-US` & `zh-CN`、浅色 & 深色、宽屏 & `1024×720` 窄屏、流式态 & 结算态 & 弹层展开）人工看图验收。
- **硬约束（`AGENTS.md`）**：
  - 单一事实源：共享脚本权重估算与单步吞吐计算纯函数统一沉淀在 `@opencorvus-ai/util/token-throughput`；后端 `util/token.ts`、`context-diagnostics.ts` 与前端 `tree-writer.ts`、`floating-status-telemetry.ts` 共用同一权威公式。
  - 禁止新增/运行任何 UI/DOM 自动化测试；采用可见真实浏览器 GUI 与人工截图复核。
  - 中英双语完整覆盖，仅使用既有语义设计令牌；保留工作区所有无关改动，仅提交本任务文件并自动推送。
- **已读资料与全仓检索**：
  - `packages/opencorvus/src/session/{message,processor,index,context-diagnostics,session.sql}.ts`、`packages/opencorvus/src/util/{token,llm-stream-observation}.ts`、`packages/opencorvus/src/usage/index.ts`、`packages/util/package.json`
  - `packages/overlay/src/components/FloatingStatusHud.tsx`、`packages/overlay/src/utils/{floating-status-telemetry,format-usage}.ts`、`packages/overlay/src/services/{session-context,tree-writer}.ts`、`packages/overlay/src/styles/surfaces/floating-status-hud.css`、`packages/overlay/test/floating-status-telemetry.test.ts`
  - `specs/records/2026-12/{2026-12-10-floating-kv-status-bar,2026-12-16-hud-context-composition}.md`

---

## 一、核心计量模型与防失真设计

### 1. 共享单源核心（`packages/util/src/token-throughput.ts`）
1. **CJK 敏感脚本密度估算**：将原 `packages/opencorvus/src/util/token.ts` 的 `isDenseScript` / `countScripts` / `weightCounts` / `estimate` 上提至 `@opencorvus-ai/util/token-throughput`（`packages/opencorvus/src/util/token.ts` 直接转发复用），保证后端上下文估算与前端流式 `~tok/s` 使用字节一致的 Token 密度模型（中文/日韩约 `1.5` 字符/Token，拉丁约 `4` 字符/Token）。
2. **权威单步吞吐公式 `resolveStepThroughput(tokens, timing)`**：
   - `outputTokens = finiteNonNegative(tokens.output) + finiteNonNegative(tokens.reasoning)`
   - 若 `outputTokens <= 0` 或 `!timing` 或 `timing.durationMs <= 0`，返回 `null`。
   - **纯解码模式（`basis: "decode"`）**：当 `!timing.hiddenReasoning`、存在有效 `timing.outputDurationMs >= 100` 且 `outputTokens >= 2` 时，取 `generationMs = Math.min(timing.outputDurationMs, timing.durationMs)`（排除网络与 Prompt Prefill 的 TTFT）。
   - **整步模式（`basis: "step"`）**：当 `timing.hiddenReasoning === true`（模型在首字正文之前静默消耗了大量未流式输出的推理 Token），或 `outputDurationMs` 缺失 / `< 100ms` / `outputTokens < 2`（单包突发/极短回复）时，取 `generationMs = timing.durationMs`，彻底避免将静默推理 Token 或单包回复除于毫秒级突发时间导致数百/数千 `tok/s` 虚高。
   - `tokensPerSec = round1(outputTokens / (generationMs / 1000))`。
3. **多步会话加权聚合 `summarizeStepThroughputs(steps)`**：
   - 仅遍历带有效 `resolveStepThroughput` 结果的非摘要步；
   - `totalOutputTokens = Σ step.outputTokens`，`totalGenerationMs = Σ step.generationMs`；
   - `averageTokensPerSec = totalGenerationMs > 0 ? round1(totalOutputTokens / (totalGenerationMs / 1000)) : null`；
   - `averageFirstTokenMs` 对记录了有效 `firstTokenMs` 的步骤取均值；
   - `latest` 取最新一条实测步。

### 2. 后端精确计时采集（`message.ts` + `processor.ts` + `context-diagnostics.ts`）
1. **`Message.StepTiming` 与 `Message.StepFinishPart.timing`**：
   - 在 `packages/opencorvus/src/session/message.ts` 定义 `StepTiming`（`durationMs`、`firstTokenMs?`、`outputDurationMs?`、`hiddenReasoning?`）并作为可选字段挂入 `StepFinishPart`（`VisiblePart` 自动继承，`PartTable.data` 为 JSON 列，向后兼容所有历史库行）。
2. **`SessionProcessor` 单调时钟采集（`packages/opencorvus/src/session/processor.ts`）**：
   - 在 `withLLMActivity` 每次尝试内部初始化独立步骤计时器（隔离重试失败与退避）：
     - `request.start()` 前记录 `stepStartedAt = performance.now()`；
     - 收到首个非空 `text-delta`、`reasoning-delta`、`tool-input-delta` 或 `tool-call` 时记录 `firstOutputAt`；同时累计 `streamedReasoningChars`；
     - 在服务端工具 `run.pause` / `run.resume` 处累计 `pausedMs` 与 `pausedBeforeFirstOutputMs`；
     - 在 `case "finish-step"` 抵达瞬间（**早于 Phase 2 本地工具执行**）计算并锁定 `stepTiming`，无论立即写入 `step-finish` 还是经由 `deferredStepFinish` 延后写入，均原样落盘该 `timing`。
   - `hiddenReasoning = usage.tokens.reasoning > 0 && streamedReasoningChars === 0 ? true : undefined`。
3. **`SessionContextDiagnostics` 诊断报告（`packages/opencorvus/src/session/context-diagnostics.ts`）**：
   - 在 `SessionContextDiagnosticsReportSchema` 新增可选 `throughput` 字段（`measuredSteps`、`totalOutputTokens`、`totalGenerationMs`、`averageTokensPerSec`、`averageFirstTokenMs`、`latest`），遍历 `step-finish`（排除 `msg.info.summary === true`）汇总并同步输出到 `formatReport`。

### 3. 前端实时追踪与 HUD 展示（`tree-writer.ts` + `floating-status-telemetry.ts` + `FloatingStatusHud.tsx`）
1. **按 `sessionID` 隔离的实时吞吐追踪器（`packages/overlay/src/services/tree-writer.ts`）**：
   - 暴露响应式信号读取 `sessionThroughputSignal(sessionID)`：
     - `step-start` 开启/重置该会话的流式估算上下文；
     - `message.part.delta` 与 `message.part.updated`（`text`、`reasoning`、处于 `pending` 且含 `raw` 的 `tool`）按 `partID` 幂等更新 CJK 权重估算（重复快照绝不双计），首段非空输出锁定 `firstDeltaAt`；
     - 一旦出现 `tool` 进入 `running`、收到 `step-finish` 或 `agent.execution.lifecycle` 变为 `idle`/`terminal`/`retry`，立刻停止流式计时；
     - 收到 `step-finish`（含历史回放 `ingestPersistedConversationMessage` / `hydrateConversationView`）时立即通过 `resolveStepThroughput` 写入该会话最新权威结算步，保证 SSE 结算瞬间零延迟切换精确值（无需等待 `/context` HTTP 返回），并随 `resetWriter` 清空。
2. **HUD 界面集成（`FloatingStatusHud.tsx` + `floating-status-hud.css`）**：
   - **零冗余顶层胶囊**：直接融入现有 Token 用量胶囊（`UsagePill`），并在首次流式尚无已结算 Token 时也允许胶囊显示（如 `[🗄 ~68.4 tok/s]` -> 结算后 `[🗄 55K tok · 缓存命中 75% · 72.1 tok/s]`）；
   - 流式态以 `.oc-stat-pill__live` 高亮 `~XX.X tok/s` 并仅在 `live.active && live.firstDeltaAt !== null` 时以 250ms 轻量刷新，空闲零定时器；
   - 窄容器（`< 520px`）自动隐藏缓存命中段以保 `tok` 与 `tok/s` 清晰不折行，且全量启用 `tabular-nums` 防抖动；
   - 点击 Token 用量浮窗后展示完整速率明细（**生成速度**含精确 Token/时长依据、多步时展示**会话平均**、有首字延迟时展示 **首字延迟 / TTFT**）；全局 `Today` 作用域下不展示会话速度。

---

## 二、实施与验证清单

1. 新增 `packages/util/src/token-throughput.ts` 与单元测试 `packages/util/test/token-throughput.test.ts`，令 `packages/opencorvus/src/util/token.ts` 复用同一单源脚本权重实现。
2. 更新 `packages/opencorvus/src/session/{message,processor,context-diagnostics}.ts` 及后端单元测试（`context-composition-diagnostics.test.ts` + 处理器计时测试）。
3. 同步 SDK 与 API 文档：`bun run --cwd packages/sdk/js build` + `bun run docs:api`。
4. 更新前端 `packages/overlay/src/services/{session-context,tree-writer}.ts`、`utils/floating-status-telemetry.ts`、`components/FloatingStatusHud.tsx`、`styles/surfaces/floating-status-hud.css`、`i18n/{en-US,zh-CN}.json` 及单元测试 `packages/overlay/test/floating-status-telemetry.test.ts`。
5. 全量校验：`check:architecture-index`、`api:routes-check`、`docs:check`、`check:css-tokens`、`check:i18n`、`typecheck`、`overlay build`、相关前后端单元测试，以及隔离 `openai/gpt-6.1-sol` + 可见浏览器 GUI（流式实时 `~tok/s`、结算精确 `tok/s`、多步工具调用不污染、弹层明细、中英双语、浅色/深色、`1024×720` 窄屏）人工看图验收。

---

## 三、验证证据（2026-12-19）

1. **单源核心与前后端单元测试**：
   - `bun test packages/util/test/token-throughput.test.ts`：10/10 通过（拉丁/CJK 脚本密度、纯解码 vs 整步回退、隐式推理与摘要推理检测、重叠服务端工具暂停扣除、加权多步均值无辛普森悖论、流式热身阈值与数值/时长格式化）。
   - `bun test packages/opencorvus/test/session/context-composition-diagnostics.test.ts packages/opencorvus/test/session/processor-llm-activity-retry.test.ts`：19/19 通过（含多步实测吞吐汇总、旧无 `timing` 步骤排除与压缩摘要步排除）。
   - `bun test packages/overlay/test/floating-status-telemetry.test.ts`：4/4 通过（首轮流式热身切会话作用域、SSE `step-finish` 零延迟覆盖过期 `/context`、多步加权均值、`Today` 全局作用域隐藏会话速率）。
2. **契约、文档、样式与构建检查**：
   - `bun run --cwd packages/util build`、`bun run --cwd packages/sdk/js build`、`bun run docs:api` 全部成功。
   - `bun run check:architecture-index`、`bun run api:routes-check`、`bun run docs:check`、`bun run --cwd packages/overlay check:css-tokens`、`bun run --cwd packages/overlay check:i18n`、`bun run typecheck`（8/8 packages）、`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）全部通过。
3. **真实 `openai/gpt-6.1-sol` + 可见桌面浏览器 GUI 人工看图验收（隔离端口 `17991`，`0` 控制台/页面/HTTP 错误）**：
   - **流式首轮（`HUD1`）**：首轮未结算阶段胶囊无缝展示 `[🗄 ~251 tok/s]`，无多余 `0 tok` 前缀。
   - **隐式推理自动保护与精确结算（`HUD2`/`HUD3`）**：`openai/gpt-6.1-sol` 首轮静默推理 5.57s（287 正文 + 154 推理 = 441 tok），后端自动识别 `hiddenReasoning: true` 并以 `basis: "step"` 精确结算 `33.5 tok/s (441 tok / 13.2s)`、首字延迟 `5.57s`；切换 `Today` 作用域立即隐藏会话速率。
   - **多步工具调用与加权均值（`HUD4`）**：第二轮触发真实 `read data/metrics.csv` 工具调用后，Phase 2 工具时长零污染，最新步以 `basis: "decode"` 结算 `50.4 tok/s (174 tok / 3.46s)`，3 步会话加权均值精确为 `37.9 tok/s (638 tok / 16.8s · 3 steps)`。
   - **刷新持久化与深色中文窄屏（`HUD5`/`HUD6`）**：整页刷新后从持久化 `StepFinishPart.timing` 准确恢复 `50.4 tok/s`；在深色 + `zh-CN` + `1024×720` 窄屏验收中顺手发现并修复了历史会话切换时 `/context` 先于对话记录返回的半水合竞态（改为仅在 `hasUsageTokens() || throughput.isLive` 时显示胶囊并在未水合时不渲染 `0 tok` 占位行），复核后底栏 `45.1K tok · 缓存命中 66% · 50.4 tok/s` 与中文浮窗无任何横向溢出。
