# 未声明上下文长度自定义模型的 Memory Organizer 与 HUD 运行预算回退修复方案

## Recall

### 用户原始要求
1. 询问自定义模型上下文长度如何探测及失败处理机制。
2. 指出两个真实缺陷：“没有上下文长度的时候 hud 里面不显示最长长度，而且整理 memory 显示上下文长度不够”。
3. 明确确认修复范围与语义：
   - 范围：仅修复这两处缺失上下文长度的回退（Memory Organizer 接入 `ContextBudget` + HUD 回退显示运行预算上限），保持自定义 Provider 设置表单与发现协议不变。
   - HUD 展示语义：模型未声明上下文长度时，HUD 回退显示当前生效的运行预算（默认 `256K` 或显式配置的 `compaction.max_context_tokens`），正常渲染 `已用 / 上限`、百分比与空闲段，并在可见元标注与提示文案中明确注明这是运行预算（非模型声明的真实上游上限）。
   - 备注：用户附带的 `65,536` / `BMTP_ASSISTANT_CONTEXT_TOKENS` 来自其工作区打开的外部业务项目（BMTP），不存在于 OpenCorvus 仓库；OpenCorvus 保持唯一事实来源 `ContextBudget.UNKNOWN_MODEL_CONTEXT_DEFAULT = 256_000`（可由 `compaction.max_context_tokens` 覆盖）。

### 硬约束
- 遵守 [06-provider.md](../../current/architecture/06-provider.md)：Provider 的未知物理容量保持未知（`contextLimitTokens` 继续为 `null`），配置/默认窗口提供已知运行预算，不冒充 Provider 物理上限。
- 单一事实来源：所有上下文预算与回退口径统一复用 `ContextBudget`（`packages/opencorvus/src/session/context-budget.ts`），禁止再写第二套手算上限或平行默认常量。
- 不新增、修改或运行 UI（User Interface，用户界面）自动化测试；UI 改动必须通过独立开发的真实可见 GUI（Graphical User Interface，图形用户界面）交互与截图人工视觉复核验收，在 Windows 上以 Node.js 启动 Playwright（`headless: false`）。
- 保留工作区中所有无关未提交改动；对含多方改动的文件仅精确提交本任务差异。
- 中英文界面文案对称覆盖（`zh-CN.json` 与 `en-US.json`），包括无障碍名称（`aria-label`）和提示文本。

### 已读资料与全仓搜索结果
- 已读核心源码：
  - `packages/opencorvus/src/session/context-budget.ts`（`ContextBudget.UNKNOWN_MODEL_CONTEXT_DEFAULT = 256_000`、`capacity`、`usable`）
  - `packages/opencorvus/src/memory/project-memory-organizer.ts`（`usableInputTokens`、`selectPrefix`、`runUnlocked`、`generation`）
  - `packages/opencorvus/src/memory/rollout-summary.ts`（已通过 `ContextBudget.forRequest` 计算 `usableBudget`）
  - `packages/opencorvus/src/memory/global-user-memory.ts`（不依赖模型上下文下限截断）
  - `packages/opencorvus/src/memory/project/lease.ts`（验证历史 `model_context_incompatible` 状态不阻塞后续重新尝试和成功覆盖）
  - `packages/opencorvus/src/session/context-diagnostics.ts`（`resolveModelLimitsForSession`、`formatReport`）
  - `packages/opencorvus/src/session/context-composition.ts`（`SessionContextCompositionSchema` 已定义可空 `contextLimitTokens` 与 `usableLimitTokens`）
  - `packages/opencorvus/src/cli/interactive/slash.ts`（已使用 `usableLimitTokens ?? contextLimitTokens`）
  - `packages/overlay/src/utils/floating-status-telemetry.ts`（`computeContextWindowMetrics`、`resolveModelContextLimit`）
  - `packages/overlay/src/components/FloatingStatusHud.tsx`、`FloatingStatusHud.format.ts`、`hud-readings.tsx`
  - `packages/overlay/src/styles/surfaces/floating-status-hud.02-context-goal.css`
  - `packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/i18n/en-US.json`
- 已读架构与历史记录：
  - `specs/current/architecture/06-provider.md`
  - `specs/current/architecture/project-memory.md`
  - `specs/records/2026-12/2026-12-16-hud-context-composition.md`
- 全仓搜索 `limit\??\.(context|input|output)`、`contextLimitTokens`、`usableLimitTokens`、`usableInputTokens`：
  - 确认 `project-memory-organizer.ts` 是唯一绕过 `ContextBudget` 自行读取 `model.limit.input || model.limit.context` 并对 `0` 报错的记忆/执行路径；
  - 确认 `rsi/budget-ledger.ts` 的 `pricing_unavailable` 与 `acp/agent-usage.ts` 属于独立计费/外部协议契约，不属本次范围；
  - 确认 `transform-variants.ts` 的 `limit.output` 计算仅在显式开启 Anthropic reasoning 时触发，不属本次范围。

---

## 问题分析

### 1. Project Memory Organizer 误报 `model_context_incompatible`
- **现象**：当项目使用未声明 `limit.context` 与 `limit.input` 的自定义模型（`limit.context === 0`, `limit.input === undefined`）时，触发整理 `MEMORY.MD` 立即失败并进入 `model_context_incompatible`。
- **直接触发点与根因**：`packages/opencorvus/src/memory/project-memory-organizer.ts` 独立编写了 `usableInputTokens(model)`，取 `model.limit.input > 0 ? model.limit.input : model.limit.context` 后减去 `RUNTIME_RESERVE_TOKENS (2000)`。当模型未声明窗口时结果为 `0`，随后 `selectPrefix` 计算 `budget = Math.min(configuredInputBudget, 0) = 0 <= documentTokenLimit + PROTOCOL_RESERVE_TOKENS`，直接拒绝执行；同时该函数也完全忽略 `compaction.max_context_tokens` 和组合窗口的输出预留。
- **对比旧路径**：同一记忆子系统的 `rollout-summary.ts` 已接入 `ContextBudget.forRequest({ config, model })`，未受此问题影响。

### 2. HUD 在模型未声明上下文长度时不显示上限与占比
- **现象**：自定义模型未声明 `limit.context` / `limit.input` 时，HUD 胶囊仅显示 `~XXK` 与固定 28% 装饰弧，上下文组成浮窗顶栏仅显示 `~XXK` 而不显示 `/ 上限`、百分比与空闲容量行；即使配置了 `compaction.max_context_tokens` 也同样不显示。
- **直接触发点与根因**：
  1. `packages/opencorvus/src/session/context-diagnostics.ts` 的 `resolveModelLimitsForSession` 在 `rawLimit === null && config.compaction?.max_context_tokens === undefined` 时将 `ContextBudget.usable({ config, model })` 算出的 `256,000` 强行屏蔽为 `null`；
  2. `packages/overlay/src/utils/floating-status-telemetry.ts` 的 `computeContextWindowMetrics` 仅读取 `comp?.contextLimitTokens ?? input.limitTokens` 作为 `limitTokens`，从未回退至 `comp?.usableLimitTokens`。

---

## 实施方案

### 1. Project Memory Organizer 统一接入 `ContextBudget`
- 文件：`packages/opencorvus/src/memory/project-memory-organizer.ts`
- `usableInputTokens(config: Config.Info, model: Provider.Model)` 改为：
  ```ts
  Math.max(0, ContextBudget.usable({ config, model }) - RUNTIME_RESERVE_TOKENS)
  ```
- `selectPrefix` 接收有效配置 `config` 并传入 `usableInputTokens(input.config, input.model)`。
- 效果：
  - 未声明上下文长度的自定义模型沿用 `ContextBudget.UNKNOWN_MODEL_CONTEXT_DEFAULT (256,000)`（或配置的 `compaction.max_context_tokens`），不再误报 `model_context_incompatible`；
  - 声明了较小物理窗口的模型，或显式配置了过小 `compaction.max_context_tokens` 的场景，仍准确返回 `model_context_incompatible`。

### 2. 上下文诊断始终暴露真实生效的 `usableLimitTokens`
- 文件：`packages/opencorvus/src/session/context-diagnostics.ts`
- `resolveModelLimitsForSession` 保持 `contextLimitTokens: rawLimit`（未知时继续为 `null`，遵守 `06-provider.md` 不冒充 Provider 物理上限），将 `usableLimitTokens` 改为 `usable > 0 ? usable : null`。
- `formatReport` 在 `contextLimitTokens` 为空且 `usableLimitTokens` 存在时，输出 `/ <usable> (runtime budget)`。
- 不改动 `SessionContextCompositionSchema` 与 OpenAPI（OpenAPI Specification，开放应用程序接口规范）结构，保持完全向后兼容；CLI（Command-Line Interface，命令行界面）交互式 `/context` 因已读取 `usableLimitTokens ?? contextLimitTokens` 将自动受益。

### 3. HUD 诚实回退显示运行预算上限
- 文件：
  - `packages/overlay/src/utils/floating-status-telemetry.ts`
  - `packages/overlay/src/components/FloatingStatusHud.format.ts`
  - `packages/overlay/src/components/FloatingStatusHud.tsx`
  - `packages/overlay/src/i18n/zh-CN.json`
  - `packages/overlay/src/i18n/en-US.json`
- 在 `ContextWindowMetrics` 中新增 `limitSource: "model" | "runtime_budget" | null`：
  - 当模型声明了上限（`comp.contextLimitTokens` 或 catalog `limit.context` 有效）：`limitTokens = modelLimitTokens`，`limitSource = "model"`，行为与现有完全一致；
  - 当模型未声明上限但 `usableLimitTokens` 有效：`limitTokens = usableLimitTokens`，`limitSource = "runtime_budget"`，正常计算 `occupancyPct`、`freeTokens`、`freeWindowPct` 与分段条；
  - 两者皆无时：`limitTokens = null`，`limitSource = null`。
- 展示与诚实标注：
  - 胶囊按钮正常展示百分比与按比例填充的圆环；`limitSource === "runtime_budget"` 时使用对应无障碍名称 `floating_hud.context_budget_aria`；
  - 浮窗顶栏正常展示 `~已用 / 256K`（或配置值），悬浮 `title` 使用 `floating_hud.context_runtime_budget_hint` 明确注明模型未声明窗口上限、采用默认或 `compaction.max_context_tokens` 运行预算、非模型真实上限；
  - 分段条与分类行悬浮 `title` 在 `limitSource === "runtime_budget"` 时使用“占运行预算”文案而非“占总窗口”；
  - `空闲`（`Unused`）行在 `limitSource === "runtime_budget"` 时通过现有 `.oc-ctx-cat__meta` 位置展示可见标注 `运行预算（非模型上限）` / `Runtime budget (not model limit)`，并附带完整悬浮提示。

---

## 验收指标与验证计划

1. **聚焦正向单元测试**：
   - `packages/opencorvus/test/memory/project-memory.test.ts`：
     - 未声明 `limit.context` / `limit.input` 的自定义模型可正常完成 Project `MEMORY.MD` 整理；
     - 显式声明小上下文模型（如 `8,000`）与显式配置极小 `compaction.max_context_tokens` 仍准确返回 `model_context_incompatible`。
   - `packages/opencorvus/test/session/context-composition-diagnostics.test.ts`：
     - 未声明窗口的自定义模型返回 `contextLimitTokens: null`、`usableLimitTokens: 256_000`；配置 `compaction.max_context_tokens: 128_000` 时返回 `contextLimitTokens: null`、`usableLimitTokens: 128_000`；`formatReport` 输出运行预算标注。
   - `packages/overlay/test/floating-status-telemetry.test.ts`：
     - 验证 `contextLimitTokens: null, usableLimitTokens: 256_000` 时 `limitTokens === 256_000`、`limitSource === "runtime_budget"`、`occupancyPct` / `freeTokens` / `barSegments` 准确计算；验证模型已声明上限时 `limitSource === "model"`。
2. **静态与构建检查**：
   - `bun run check:architecture-index`
   - `bun run docs:check`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run typecheck`
   - `bun run --cwd packages/overlay build`
3. **真实可见 GUI 验收（Node.js Playwright, `headless: false`）**：
   - 启动隔离的开发模式服务（内置一个未声明 `limit.context` 的自定义模型及其真实会话消息），访问 `http://localhost:<port>/ui`；
   - 在中文与英文、深色与浅色主题下展开 HUD 上下文组成浮窗，截图并人工查看确认 `已用 / 256K`、百分比、空闲段与 `运行预算（非模型上限）` / `Runtime budget (not model limit)` 标注清晰、对齐、无重叠或截断。
